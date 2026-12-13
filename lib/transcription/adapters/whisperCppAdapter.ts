import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildWordsFromWhisperX, type WhisperXJsonInput } from "../../hinglish";
import { resolveAsrLanguageMode, type TranscriptLanguage } from "../../languages";
import type {
  LocalTranscriptionAdapter,
  TranscriptionJobResult,
} from "../types";

interface WhisperCppToken {
  text?: string;
  offsets?: { from?: number; to?: number };
  p?: number;
}

interface WhisperCppSegment {
  offsets?: { from?: number; to?: number };
  text?: string;
  tokens?: WhisperCppToken[];
}

interface WhisperCppOutput {
  result?: { language?: string };
  transcription?: WhisperCppSegment[];
}

function resolveWhisperCppLang(mode: TranscriptLanguage): string {
  const base = resolveAsrLanguageMode(mode);
  if (base === "hinglish" || base === "hi") return "hi";
  if (base === "auto") return "auto";
  return base;
}

function whisperCppPrompt(mode: TranscriptLanguage): string | null {
  if (mode === "hinglish") {
    return "Hindi और English mixed conversation (Hinglish). Hindi words Devanagari में और English words Latin script में लिखें।";
  }
  if (mode === "hi") {
    return "नमस्ते, यह हिंदी बातचीत है। Brand names और English शब्द सुरक्षित रखें।";
  }
  return null;
}

/**
 * Convert whisper.cpp `-ojf` full JSON output into HotScript's unified
 * WhisperX segment/word structure, keeping word-level offsets intact.
 */
export function convertWhisperCppJson(raw: WhisperCppOutput): WhisperXJsonInput {
  const segments = (raw.transcription ?? []).map((seg) => {
    const segStart = (seg.offsets?.from ?? 0) / 1000;
    const segEnd = (seg.offsets?.to ?? 0) / 1000;
    const text = (seg.text ?? "").trim();

    // Group subword tokens (tokens without leading space attach to the current word)
    const words: Array<{ word: string; start: number; end: number; score?: number }> = [];
    for (const tok of seg.tokens ?? []) {
      const piece = tok.text ?? "";
      // Skip special control tokens like [_BEG_], [_TT_123], [_EOT_]
      if (!piece || /^\[_.*_\]$/.test(piece.trim())) continue;
      const tStart = (tok.offsets?.from ?? seg.offsets?.from ?? 0) / 1000;
      const tEnd = (tok.offsets?.to ?? seg.offsets?.to ?? 0) / 1000;
      const startsNewWord = /^\s/.test(piece) || words.length === 0;
      const clean = piece.trim();
      if (!clean) continue;
      if (startsNewWord) {
        words.push({
          word: clean,
          start: tStart,
          end: Math.max(tEnd, tStart + 0.02),
          ...(typeof tok.p === "number" ? { score: tok.p } : {}),
        });
      } else {
        const prev = words[words.length - 1];
        prev.word += clean;
        prev.end = Math.max(prev.end, tEnd);
      }
    }

    return {
      start: segStart,
      end: Math.max(segEnd, segStart + 0.02),
      text,
      ...(words.length > 0 ? { words } : {}),
    };
  });

  return {
    language: raw.result?.language,
    segments,
  };
}

export const whisperCppAdapter: LocalTranscriptionAdapter = {
  kind: "whisper-cpp",
  async transcribe({
    inputWavPath,
    outputDir,
    language,
    device,
    executable,
    modelPath,
    signal,
    onProgress,
  }): Promise<TranscriptionJobResult> {
    if (!modelPath || !existsSync(modelPath)) {
      throw new Error(
        `whisper.cpp model file was not found (${modelPath ?? "unset"}). Set HOTSCRIPT_WHISPER_CPP_MODEL or configure it in Settings.`
      );
    }

    const outPrefix = path.join(outputDir, "audio");
    const jsonPath = `${outPrefix}.json`;
    const lang = resolveWhisperCppLang(language);
    const prompt = whisperCppPrompt(language);

    // Strictly transcribe — NEVER pass -tr / --translate.
    const args = [
      "-m",
      modelPath,
      "-f",
      inputWavPath,
      "-l",
      lang,
      "-ojf",
      "-of",
      outPrefix,
      ...(device === "cpu" ? ["-ng"] : []),
      ...(prompt ? ["--prompt", prompt] : []),
    ];

    onProgress?.({
      stage: "loading",
      message: "Transcribing locally with whisper.cpp…",
      value: 0.15,
    });

    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, args, {
        windowsHide: true,
        shell: false,
      });
      let stderr = "";
      let stdout = "";
      let aborted = false;

      const handleAbort = () => {
        aborted = true;
        try {
          child.kill();
        } catch {
          // ignore
        }
        reject(new Error("Transcription aborted by client."));
      };

      if (signal) {
        if (signal.aborted) {
          handleAbort();
          return;
        }
        signal.addEventListener("abort", handleAbort, { once: true });
      }

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", (err) => {
        signal?.removeEventListener("abort", handleAbort);
        if (!aborted) reject(err);
      });
      child.on("close", (code) => {
        signal?.removeEventListener("abort", handleAbort);
        if (aborted) return;
        if (code === 0) resolve();
        else {
          reject(
            new Error(
              (stderr || stdout || `whisper-cli exited with code ${code}`).slice(-6000)
            )
          );
        }
      });
    });

    onProgress?.({
      stage: "done",
      message: "Finalizing transcript…",
      value: 0.95,
    });

    const parsedRaw = JSON.parse(await readFile(jsonPath, "utf8")) as WhisperCppOutput;
    const normalizedInput = convertWhisperCppJson(parsedRaw);
    const { words, rawWords, changes } = buildWordsFromWhisperX(
      normalizedInput,
      language
    );

    const activeDevice =
      device === "cpu"
        ? "cpu"
        : process.platform === "darwin" && process.arch === "arm64"
          ? "metal"
          : "cpu";

    return {
      words,
      rawWords,
      normalizations: changes,
      language,
      detectedLanguage:
        typeof normalizedInput.language === "string"
          ? normalizedInput.language
          : language,
      engine: "whisper-cpp",
      device: activeDevice,
      speechSegments: [],
      warnings: [],
    };
  },
};
