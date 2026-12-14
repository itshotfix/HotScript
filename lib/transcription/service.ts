import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { requiresIndicEngine, TRANSCRIPT_LANGUAGES, type TranscriptLanguage } from "../languages";
import {
  createPythonWhisperAdapter,
  PythonTranscriptionProcessError,
} from "./adapters/pythonWhisperAdapter";
import { whisperCppAdapter } from "./adapters/whisperCppAdapter";
import { detectSpeakers, labelSpeakers } from "./speakers";
import { en } from "../i18n/messages/en";
import { saveTranscriptionConfig } from "./configStore";
import {
  createErrorId,
  createStageTracker,
  sanitizeDiagnosticText,
  type DependencyVersionsSnapshot,
  type StageDiagnosticEntry,
  type TranscriptionFailureReport,
  type TranscriptionStageName,
} from "./diagnostics";
import {
  createHostPlatformEnv,
  getHotScriptCacheDir,
  getManagedWhisperVenvDir,
  getTranscriptionScriptsDir,
  venvPythonCandidates,
} from "./paths";
import {
  invalidateRuntimeDiagnosticsCache,
  resolveLocalTranscriptionRuntime,
} from "./runtimeResolver";
import type {
  ComputeDeviceOption,
  LocalTranscriptionAdapter,
  RuntimeDiagnostics,
  TranscriptionConfig,
  TranscriptionEngineKind,
  TranscriptionJobResult,
  TranscriptionProgressEvent,
} from "./types";

const ADAPTERS: Record<TranscriptionEngineKind, LocalTranscriptionAdapter> = {
  whisperx: createPythonWhisperAdapter("whisperx"),
  "faster-whisper": createPythonWhisperAdapter("faster-whisper"),
  "whisper-cpp": whisperCppAdapter,
};

export class LocalRuntimeUnavailableError extends Error {
  readonly code = "NO_LOCAL_RUNTIME";
  readonly diagnostics: RuntimeDiagnostics;

  constructor(diagnostics: RuntimeDiagnostics) {
    super(diagnostics.errorMessage ?? diagnostics.guidance.summary);
    this.name = "LocalRuntimeUnavailableError";
    this.diagnostics = diagnostics;
  }
}

export function getDiagnosticLogPath(): string {
  const pEnv = createHostPlatformEnv();
  return path.join(getHotScriptCacheDir(pEnv), "logs", "transcription-diagnostics.log");
}

/**
 * Persist technical error details and tracebacks to a local developer log
 * without surfacing stack traces or internal backend details to the normal UI.
 */
export function logTranscriptionDiagnostic(context: string, err: unknown): void {
  const detail = err instanceof Error ? err.stack || err.message : String(err);
  const stamp = new Date().toISOString();
  console.error(`[HotScript:${context}]`, detail);
  try {
    const logPath = getDiagnosticLogPath();
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `[${stamp}] [${context}]\n${detail}\n---\n`, "utf8");
  } catch {
    // Best-effort local log write.
  }
}

let lastFailureReport: TranscriptionFailureReport | null = null;

export function getLastTranscriptionFailure(): TranscriptionFailureReport | null {
  return lastFailureReport;
}

export function extractDependencyVersions(
  diagnostics: RuntimeDiagnostics
): DependencyVersionsSnapshot {
  const active = diagnostics.checkedCandidates.find(
    (c) => c.kind === "python" && (c.path === diagnostics.activeExecutable || c.usable)
  );
  return {
    python: active?.version ?? null,
    fasterWhisper: active?.packages?.fasterWhisperVersion ?? null,
    pyav: active?.packages?.avVersion ?? null,
  };
}

export function recordTranscriptionFailure(params: {
  err: unknown;
  failedStage?: TranscriptionStageName | "unknown";
  lastSuccessfulStage?: TranscriptionStageName | null;
  httpStatus?: number | null;
  diagnostics?: RuntimeDiagnostics;
  stageHistory?: Array<{
    stage: TranscriptionStageName;
    durationMs: number;
    status: "ok" | "error";
  }>;
}): TranscriptionFailureReport {
  const diag = params.diagnostics ?? resolveLocalTranscriptionRuntime();
  const rawMessage = params.err instanceof Error ? params.err.message : String(params.err);
  const pythonExitCode =
    params.err instanceof PythonTranscriptionProcessError ? params.err.exitCode : null;
  const report: TranscriptionFailureReport = {
    errorId: createErrorId(),
    timestamp: new Date().toISOString(),
    failedStage: params.failedStage ?? "unknown",
    lastSuccessfulStage: params.lastSuccessfulStage ?? null,
    message: sanitizeDiagnosticText(rawMessage),
    httpStatus: params.httpStatus ?? null,
    pythonExitCode,
    engine: diag.activeEngine,
    dependencies: extractDependencyVersions(diag),
    diagnosticLogPath: getDiagnosticLogPath(),
    stageHistory: params.stageHistory,
  };
  lastFailureReport = report;
  return report;
}

export function getLocalTranscriptionDiagnostics(options?: {
  refresh?: boolean;
}): RuntimeDiagnostics {
  const diag = resolveLocalTranscriptionRuntime({ refresh: options?.refresh });
  return {
    ...diag,
    lastFailure: lastFailureReport,
  };
}

export function updateLocalTranscriptionConfig(
  patch: Partial<TranscriptionConfig>
): RuntimeDiagnostics {
  saveTranscriptionConfig(patch);
  invalidateRuntimeDiagnosticsCache();
  return resolveLocalTranscriptionRuntime({ refresh: true });
}

interface ProcessResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Keep only the tail of long pip / setup output; errors only use the last 4 KB. */
const MAX_CAPTURED_OUTPUT = 64 * 1024;

/**
 * Async replacement for `spawnSync`: a pip install can take minutes, and a
 * synchronous call blocks the whole Next.js server (or the Electron main
 * process, freezing the app window) for that long.
 */
function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; env?: NodeJS.ProcessEnv }
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      finish({ status: null, stdout, stderr, error: err as Error });
      return;
    }
    timer = setTimeout(() => {
      child.kill();
      finish({
        status: null,
        stdout,
        stderr,
        error: new Error(`Timed out after ${Math.round(options.timeoutMs / 1000)}s.`),
      });
    }, options.timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = (stdout + chunk).slice(-MAX_CAPTURED_OUTPUT);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_CAPTURED_OUTPUT);
    });
    child.on("error", (err) => finish({ status: null, stdout, stderr, error: err }));
    child.on("close", (code) => finish({ status: code, stdout, stderr }));
  });
}

let repairInFlight: Promise<RuntimeDiagnostics> | null = null;

/**
 * Repair or bootstrap the managed Python runtime using its own Python
 * executable (`-m pip install -r scripts/requirements-transcription.txt`).
 * Preserves user config, transcripts, media, and dictionaries.
 *
 * Only one repair runs at a time: two pip installs into the same venv would
 * corrupt it, so a second call while one is running gets the same result.
 */
export function repairManagedRuntime(targetPythonPath?: string): Promise<RuntimeDiagnostics> {
  if (!repairInFlight) {
    repairInFlight = runRepair(targetPythonPath).finally(() => {
      repairInFlight = null;
    });
  }
  return repairInFlight;
}

async function runRepair(targetPythonPath?: string): Promise<RuntimeDiagnostics> {
  const pEnv = createHostPlatformEnv();
  const managedVenv = getManagedWhisperVenvDir(pEnv);
  const pyExe =
    targetPythonPath && existsSync(targetPythonPath)
      ? targetPythonPath
      : venvPythonCandidates(managedVenv, pEnv.platform).find((p) => existsSync(p));
  const scriptsDir = getTranscriptionScriptsDir(pEnv);
  const reqFile = path.join(scriptsDir, "requirements-transcription.txt");
  const setupScript = path.join(scriptsDir, "setup-transcription.mjs");

  if (!pyExe) {
    // No managed venv yet — run setup-transcription.mjs to create one cleanly.
    // Inside Electron, process.execPath is the HotScript app itself, so it is
    // told to behave as plain Node; otherwise this would open a second window.
    const setupRes = await runProcess(process.execPath, [setupScript], {
      cwd: scriptsDir,
      timeoutMs: 300_000,
      env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : undefined,
    });
    if (setupRes.error || setupRes.status !== 0) {
      const msg =
        setupRes.stderr ||
        setupRes.stdout ||
        setupRes.error?.message ||
        "Managed runtime setup failed.";
      logTranscriptionDiagnostic("repairManagedRuntime:setup", msg);
      throw new Error(msg.slice(-4000));
    }
  } else {
    // Ensure pip is seeded inside the managed venv before installing.
    const pipCheck = await runProcess(pyExe, ["-m", "pip", "--version"], {
      timeoutMs: 15_000,
    });
    if (pipCheck.error || pipCheck.status !== 0) {
      const seedRes = await runProcess(pyExe, ["-m", "ensurepip", "--upgrade"], {
        timeoutMs: 60_000,
      });
      if (seedRes.error || seedRes.status !== 0) {
        logTranscriptionDiagnostic(
          "repairManagedRuntime:ensurepip",
          seedRes.stderr || seedRes.stdout || seedRes.error?.message
        );
      }
    }

    const pipArgs = existsSync(reqFile)
      ? ["-m", "pip", "install", "--force-reinstall", "-r", reqFile]
      : ["-m", "pip", "install", "--force-reinstall", "faster-whisper>=1.2.1", "av==18.1.0"];
    const installRes = await runProcess(pyExe, pipArgs, {
      timeoutMs: 300_000,
    });
    if (installRes.error || installRes.status !== 0) {
      const msg =
        installRes.stderr || installRes.stdout || installRes.error?.message || "pip repair failed.";
      logTranscriptionDiagnostic("repairManagedRuntime:pip", msg);
      throw new Error(msg.slice(-4000));
    }
  }

  invalidateRuntimeDiagnosticsCache();
  return resolveLocalTranscriptionRuntime({ refresh: true });
}

/**
 * Validate compatibility at startup / pre-transcription, auto-repairing a
 * managed venv that has an incompatible PyAV version before failing.
 */
export async function ensureCompatibleLocalRuntime(): Promise<RuntimeDiagnostics> {
  let diagnostics = resolveLocalTranscriptionRuntime();
  if (diagnostics.ready) return diagnostics;

  const repairable = diagnostics.checkedCandidates.find(
    (c) =>
      c.kind === "python" &&
      c.exists &&
      c.incompatibleReason === "pyav-metadata-errors" &&
      c.canAutoRepair
  );
  if (repairable) {
    try {
      diagnostics = await repairManagedRuntime(repairable.path);
    } catch (err) {
      logTranscriptionDiagnostic("auto-repair", err);
    }
  }
  return diagnostics;
}

export async function transcribeWavLocally(params: {
  wavBytes: Uint8Array | Buffer;
  language: TranscriptLanguage;
  emitProgress?: boolean;
  signal?: AbortSignal;
  onProgress?: (event: TranscriptionProgressEvent) => void;
  preferredModel?: string;
  preferredDevice?: ComputeDeviceOption;
}): Promise<TranscriptionJobResult> {
  const diagnostics = await ensureCompatibleLocalRuntime();
  if (!diagnostics.ready || !diagnostics.activeEngine || !diagnostics.activeExecutable) {
    throw new LocalRuntimeUnavailableError(diagnostics);
  }

  if (requiresIndicEngine(params.language) && diagnostics.activeEngine === "whisper-cpp") {
    // whisper.cpp has no model for this language; only the Python runtime
    // carries the Indian-language engine.
    throw new Error(
      `${TRANSCRIPT_LANGUAGES[params.language].label} needs the Python transcription engine (WhisperX or faster-whisper), but whisper.cpp is selected. Change the engine in transcription settings and try again.`
    );
  }
  const adapter = ADAPTERS[diagnostics.activeEngine];
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "hotscript-transcribe-"));
  const stageHistory: Array<{
    stage: TranscriptionStageName;
    durationMs: number;
    status: "ok" | "error";
  }> = [];
  let lastOkStage: TranscriptionStageName | null = null;
  let failedStage: TranscriptionStageName | "unknown" = "audio_preparation";
  const logStage = (entry: StageDiagnosticEntry) => {
    stageHistory.push({
      stage: entry.stage,
      durationMs: entry.durationMs,
      status: entry.status,
    });
    if (entry.status === "ok") {
      lastOkStage = entry.stage;
    } else {
      failedStage = entry.stage;
    }
    logTranscriptionDiagnostic(`stage:${entry.stage}`, JSON.stringify(entry));
  };
  const tracker = createStageTracker(logStage);
  try {
    tracker.start("audio_preparation");
    const inputWavPath = path.join(tempDir, "audio.wav");
    const outputDir = path.join(tempDir, "transcript");
    await writeFile(inputWavPath, params.wavBytes);
    await mkdir(outputDir, { recursive: true });
    tracker.end("audio_preparation", "ok", {
      detail: `bytes=${params.wavBytes.byteLength}`,
    });
    failedStage = "speech_recognition";

    const model = params.preferredModel?.trim() || diagnostics.model;
    const device =
      params.preferredDevice ??
      (diagnostics.config.preferredDevice ||
        ((process.env.HOTSCRIPT_WHISPERX_DEVICE?.trim() as ComputeDeviceOption | undefined) ??
          "auto"));

    const result = await adapter.transcribe({
      inputWavPath,
      outputDir,
      language: params.language,
      model,
      device,
      executable: diagnostics.activeExecutable,
      modelPath: diagnostics.activeModelPath ?? undefined,
      runnerScript: diagnostics.runnerScript,
      emitProgress: Boolean(params.emitProgress),
      signal: params.signal,
      onProgress: params.onProgress,
      onStageDiagnostic: logStage,
    });

    // The Python engines return no speakers; detect them here. Never fatal.
    if (diagnostics.activeEngine !== "whisper-cpp" && result.words.length > 0) {
      const speakersBefore = new Set(result.words.map((w) => w.speaker)).size;
      if (speakersBefore <= 1) {
        params.onProgress?.({ stage: "speakers", message: en["progress.speakers"], value: null });
        try {
          const segments = await detectSpeakers({
            pythonExe: diagnostics.activeExecutable,
            scriptsDir: path.dirname(diagnostics.runnerScript),
            inputWavPath,
            outputJsonPath: path.join(tempDir, "speakers.json"),
            signal: params.signal,
          });
          if (segments.length > 0) {
            labelSpeakers(result.words, segments);
            labelSpeakers(result.rawWords, segments);
          }
        } catch (err) {
          if (params.signal?.aborted) throw err;
          logTranscriptionDiagnostic("speaker-detection", err);
          result.warnings.push("Speaker detection was skipped; all words are on one speaker.");
        }
      }
    }

    lastFailureReport = null;
    return result;
  } catch (err) {
    recordTranscriptionFailure({
      err,
      failedStage,
      lastSuccessfulStage: lastOkStage,
      diagnostics,
      stageHistory,
    });
    logTranscriptionDiagnostic("transcribeWavLocally", err);
    throw err;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
