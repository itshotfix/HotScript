/**
 * Internal stage-level timing & structured failure diagnostics for the
 * transcription lifecycle. Kept developer-facing and privacy-safe (redacts
 * user home paths and avoids media/transcript contents).
 */

export type TranscriptionStageName =
  | "audio_preparation"
  | "speech_recognition"
  | "word_alignment"
  | "transcript_normalization"
  | "script_conversion"
  | "filler_detection"
  | "result_serialization"
  | "backend_response_completion"
  | "frontend_transcript_import"
  | "editor_ready";

export interface StageDiagnosticEntry {
  stage: TranscriptionStageName;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  status: "ok" | "error";
  detail?: string;
  error?: string;
}

export interface DependencyVersionsSnapshot {
  python?: string | null;
  fasterWhisper?: string | null;
  pyav?: string | null;
}

export interface TranscriptionFailureReport {
  errorId: string;
  timestamp: string;
  failedStage: TranscriptionStageName | "unknown";
  lastSuccessfulStage: TranscriptionStageName | null;
  message: string;
  httpStatus?: number | null;
  pythonExitCode?: number | null;
  engine?: string | null;
  dependencies?: DependencyVersionsSnapshot;
  diagnosticLogPath?: string | null;
  stageHistory?: Array<{
    stage: TranscriptionStageName;
    durationMs: number;
    status: "ok" | "error";
  }>;
}

export interface StageTracker {
  start: (stage: TranscriptionStageName) => void;
  end: (
    stage: TranscriptionStageName,
    status: "ok" | "error",
    info?: { detail?: string; error?: unknown }
  ) => StageDiagnosticEntry;
}

export function createErrorId(): string {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(
    d.getUTCDate()
  ).padStart(2, "0")}`;
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0")
    .toUpperCase();
  return `HS-${ymd}-${rand}`;
}

/**
 * Redact personal home directories and temporary media paths from developer
 * diagnostics so reports can be safely copied/shared without leaking user paths.
 */
export function sanitizeDiagnosticText(raw: string): string {
  return raw
    .replace(/\/Users\/[^/\s"'`]+/g, "~")
    .replace(/\/home\/[^/\s"'`]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, "~")
    .replace(/\/var\/folders\/[^\s"'`]+/g, "<tmp>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

export function formatDiagnosticsReportText(
  report: TranscriptionFailureReport
): string {
  const lines = [
    `HotScript Transcription Diagnostics`,
    `Error ID: ${report.errorId}`,
    `Timestamp: ${report.timestamp}`,
    `Failed Stage: ${report.failedStage}`,
    `Last Successful Stage: ${report.lastSuccessfulStage ?? "none"}`,
    `Error Message: ${sanitizeDiagnosticText(report.message)}`,
  ];
  if (typeof report.httpStatus === "number") {
    lines.push(`HTTP Status: ${report.httpStatus}`);
  }
  if (typeof report.pythonExitCode === "number") {
    lines.push(`Python Exit Code: ${report.pythonExitCode}`);
  }
  if (report.engine) {
    lines.push(`Engine: ${report.engine}`);
  }
  if (report.dependencies) {
    const depParts: string[] = [];
    if (report.dependencies.python) depParts.push(`Python ${report.dependencies.python}`);
    if (report.dependencies.fasterWhisper) {
      depParts.push(`faster-whisper ${report.dependencies.fasterWhisper}`);
    }
    if (report.dependencies.pyav) depParts.push(`PyAV ${report.dependencies.pyav}`);
    if (depParts.length > 0) {
      lines.push(`Dependencies: ${depParts.join(", ")}`);
    }
  }
  if (report.diagnosticLogPath) {
    lines.push(`Local Log: ${sanitizeDiagnosticText(report.diagnosticLogPath)}`);
  }
  if (report.stageHistory && report.stageHistory.length > 0) {
    lines.push(
      `Stages: ${report.stageHistory
        .map((s) => `${s.stage}=${s.status}(${s.durationMs}ms)`)
        .join(" -> ")}`
    );
  }
  return lines.join("\n");
}

export function createStageTracker(
  onEntry: (entry: StageDiagnosticEntry) => void
): StageTracker {
  const active = new Map<
    TranscriptionStageName,
    { startedAt: string; startedMs: number }
  >();

  return {
    start(stage) {
      active.set(stage, {
        startedAt: new Date().toISOString(),
        startedMs: Date.now(),
      });
    },
    end(stage, status, info) {
      const completedAt = new Date().toISOString();
      const nowMs = Date.now();
      const rec = active.get(stage);
      active.delete(stage);
      const startedAt = rec?.startedAt ?? completedAt;
      const durationMs = rec ? Math.max(0, nowMs - rec.startedMs) : 0;
      const entry: StageDiagnosticEntry = {
        stage,
        startedAt,
        completedAt,
        durationMs,
        status,
        ...(info?.detail ? { detail: info.detail } : {}),
        ...(info?.error !== undefined
          ? {
              error:
                info.error instanceof Error
                  ? info.error.message
                  : String(info.error),
            }
          : {}),
      };
      onEntry(entry);
      return entry;
    },
  };
}
