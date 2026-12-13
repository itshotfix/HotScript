import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildWordsFromWhisperX, type WhisperXJsonInput } from "../../hinglish";
import { resolveAsrLanguageMode, type TranscriptLanguage } from "../../languages";
import { createStageTracker, type StageDiagnosticEntry } from "../diagnostics";
import type {
  ComputeDeviceOption,
  LocalTranscriptionAdapter,
  TranscriptionEngineKind,
  TranscriptionJobResult,
  TranscriptionProgressEvent,
} from "../types";

const DEFAULT_STALL_TIMEOUT_MS = 10 * 60 * 1000;

export class PythonTranscriptionProcessError extends Error {
  readonly exitCode: number | null;
  readonly stderrTail: string;

  constructor(message: string, exitCode: number | null, stderrTail = "") {
    super(message);
    this.name = "PythonTranscriptionProcessError";
    this.exitCode = exitCode;
    this.stderrTail = stderrTail;
  }
}

function resolveStallTimeoutMs(): number {
  const raw = Number(process.env.HOTSCRIPT_TRANSCRIPTION_STALL_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_STALL_TIMEOUT_MS;
}

function mapDeviceForPython(device: ComputeDeviceOption): "auto" | "cuda" | "cpu" | "mps" {
  if (device === "cuda" || device === "cpu" || device === "mps") return device;
  // "metal" names whisper.cpp's GPU backend; for Python the Apple GPU is "auto"
  // (faster-whisper tries CTranslate2's Metal backend, then the CPU).
  if (device === "metal") return "auto";
  return "auto";
}

const PROGRESS_PREFIX = "HOTSCRIPT_PROGRESS:";

/**
 * Parse one stderr line from scripts/whisperx_transcribe.py. Returns null for
 * anything that is not a well-formed progress line.
 *
 * A line may carry one finished `segment`; it is turned into preview words
 * with the same conversion the final JSON goes through, so the live text
 * matches what the finished transcript shows (script normalization included).
 * Preview word ids start at 0 in every event: they are display-only, and the
 * final result replaces them.
 */
export function parseRunnerProgressLine(
  line: string,
  language: TranscriptLanguage
): TranscriptionProgressEvent | null {
  if (!line.startsWith(PROGRESS_PREFIX)) return null;
  let parsed: Partial<TranscriptionProgressEvent> & {
    segment?: unknown;
    reset_segments?: unknown;
  };
  try {
    parsed = JSON.parse(line.slice(PROGRESS_PREFIX.length));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const event: TranscriptionProgressEvent = {
    stage: parsed.stage,
    message: parsed.message ?? "Transcribing locally…",
    value: parsed.value ?? null,
    partial: parsed.partial,
  };
  if (parsed.reset_segments === true) event.previewReset = true;
  if (parsed.segment && typeof parsed.segment === "object") {
    try {
      const { words } = buildWordsFromWhisperX({ segments: [parsed.segment] }, language);
      if (words.length > 0) event.previewWords = words;
    } catch {
      // A malformed segment only costs the live preview, never the job.
    }
  }
  return event;
}

function runPythonProcess(
  pythonExe: string,
  args: string[],
  options: {
    signal?: AbortSignal;
    language: TranscriptLanguage;
    onProgress?: (ev: TranscriptionProgressEvent) => void;
  }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, args, {
      windowsHide: true,
      shell: false,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        HF_HUB_DISABLE_SYMLINKS: "1",
        HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
      },
    });
    let stderr = "";
    let stdout = "";
    let errBuf = "";
    let settled = false;
    const stallTimeoutMs = resolveStallTimeoutMs();
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      options?.signal?.removeEventListener("abort", handleAbort);
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const resetStallTimer = () => {
      if (stallTimer !== null) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore kill error
        }
        fail(
          new Error(
            `Local transcription stalled with no output for ${Math.round(stallTimeoutMs / 1000)}s.`
          )
        );
      }, stallTimeoutMs);
    };

    const handleAbort = () => {
      try {
        child.kill();
      } catch {
        // ignore kill error
      }
      fail(new Error("Transcription aborted by client."));
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        handleAbort();
        return;
      }
      options.signal.addEventListener("abort", handleAbort, { once: true });
    }
    resetStallTimer();

    child.stdout.on("data", (chunk) => {
      resetStallTimer();
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      resetStallTimer();
      const text = chunk.toString();
      stderr += text;
      if (!options?.onProgress) return;
      errBuf += text;
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() ?? "";
      for (const line of lines) {
        const event = parseRunnerProgressLine(line, options.language);
        if (event) options.onProgress(event);
      }
    });
    child.on("error", (err) => {
      fail(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      if (code === 0) {
        settled = true;
        cleanup();
        resolve();
      } else {
        const tail = (
          stderr ||
          stdout ||
          `Local Python transcription exited with code ${code}`
        ).slice(-6000);
        fail(new PythonTranscriptionProcessError(tail, code, tail));
      }
    });
  });
}

export function createPythonWhisperAdapter(
  kind: Extract<TranscriptionEngineKind, "whisperx" | "faster-whisper">
): LocalTranscriptionAdapter {
  return {
    kind,
    async transcribe({
      inputWavPath,
      outputDir,
      language,
      model,
      device,
      executable,
      runnerScript,
      emitProgress,
      signal,
      onProgress,
      onStageDiagnostic,
    }): Promise<TranscriptionJobResult> {
      const emitDiag = (entry: StageDiagnosticEntry) => onStageDiagnostic?.(entry);
      const tracker = createStageTracker(emitDiag);
      if (!existsSync(runnerScript)) {
        throw new Error(`Local transcription runner script is missing at ${runnerScript}`);
      }
      const jsonPath = path.join(outputDir, "audio.json");
      const pyDevice = mapDeviceForPython(device);
      const batchSize = pyDevice === "cpu" ? "2" : "8";
      const asrMode = resolveAsrLanguageMode(language);
      const args = [
        runnerScript,
        inputWavPath,
        "--output-json",
        jsonPath,
        "--engine",
        kind,
        "--mode",
        asrMode,
        "--model",
        model,
        "--device",
        pyDevice,
        "--batch-size",
        batchSize,
        "--beam-size",
        "5",
        ...(emitProgress ? ["--emit-progress"] : []),
      ];

      tracker.start("speech_recognition");
      try {
        await runPythonProcess(executable, args, { signal, language, onProgress });
      } catch (err) {
        tracker.end("speech_recognition", "error", { error: err });
        throw err;
      }

      const parsed = JSON.parse(await readFile(jsonPath, "utf8")) as WhisperXJsonInput & {
        language?: string;
        task?: string;
        device?: string;
        engine?: string;
        speech_segments?: unknown;
        warnings?: string[];
        stage_timings?: Partial<
          Record<
            "speech_recognition" | "word_alignment",
            Partial<StageDiagnosticEntry>
          >
        >;
      };

      const pyRec = parsed.stage_timings?.speech_recognition;
      if (pyRec?.startedAt && pyRec?.completedAt) {
        emitDiag({
          stage: "speech_recognition",
          startedAt: pyRec.startedAt,
          completedAt: pyRec.completedAt,
          durationMs: pyRec.durationMs ?? 0,
          status: pyRec.status === "error" ? "error" : "ok",
          detail: pyRec.detail,
        });
      } else {
        tracker.end("speech_recognition", "ok", { detail: `model=${model}` });
      }

      const pyAlign = parsed.stage_timings?.word_alignment;
      if (pyAlign?.startedAt && pyAlign?.completedAt) {
        emitDiag({
          stage: "word_alignment",
          startedAt: pyAlign.startedAt,
          completedAt: pyAlign.completedAt,
          durationMs: pyAlign.durationMs ?? 0,
          status: pyAlign.status === "error" ? "error" : "ok",
          detail: pyAlign.detail,
        });
      }

      if (parsed.task && parsed.task !== "transcribe") {
        throw new Error(
          `Unexpected transcription task "${parsed.task}"; translation is not allowed.`
        );
      }

      tracker.start("transcript_normalization");
      tracker.start("script_conversion");
      let words: TranscriptionJobResult["words"];
      let rawWords: TranscriptionJobResult["rawWords"];
      let changes: TranscriptionJobResult["normalizations"];
      try {
        ({ words, rawWords, changes } = buildWordsFromWhisperX(parsed, language));
        const urduConversions = changes.filter(
          (c) => c.rule === "urdu-to-devanagari"
        ).length;
        tracker.end("script_conversion", "ok", {
          detail: `urduToDevanagari=${urduConversions}`,
        });
        tracker.end("transcript_normalization", "ok", {
          detail: `words=${words.length} normalizations=${changes.length}`,
        });
      } catch (err) {
        tracker.end("script_conversion", "error", { error: err });
        tracker.end("transcript_normalization", "error", { error: err });
        throw err;
      }

      onProgress?.({
        stage: "normalize",
        message: "Normalizing transcript…",
        value: 0.97,
      });

      tracker.start("result_serialization");
      const speechSegments: Array<[number, number]> = Array.isArray(parsed.speech_segments)
        ? parsed.speech_segments
            .filter(
              (item): item is [number, number] =>
                Array.isArray(item) &&
                item.length === 2 &&
                Number.isFinite(Number(item[0])) &&
                Number.isFinite(Number(item[1])) &&
                Number(item[1]) > Number(item[0])
            )
            .map((item) => [Number(item[0]), Number(item[1])])
        : [];

      const activeEngine: TranscriptionEngineKind =
        parsed.engine === "faster-whisper" ? "faster-whisper" : kind;

      const result: TranscriptionJobResult = {
        words,
        rawWords,
        normalizations: changes,
        language,
        detectedLanguage: parsed.language ?? language,
        engine: activeEngine,
        device: parsed.device ?? pyDevice,
        speechSegments,
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      };
      tracker.end("result_serialization", "ok", {
        detail: `words=${result.words.length} segments=${result.speechSegments.length}`,
      });
      onProgress?.({
        stage: "serialize",
        message: "Finalizing result…",
        value: 0.99,
      });
      return result;
    },
  };
}
