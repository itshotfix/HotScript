import { ipcMain } from "electron";
import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
  type TranscriptLanguage,
} from "../lib/languages";
import { sanitizeTranscriptionConfig } from "../lib/transcription/configStore";
import {
  getLocalTranscriptionDiagnostics,
  LocalRuntimeUnavailableError,
  logTranscriptionDiagnostic,
  repairManagedRuntime,
  transcribeWavLocally,
  updateLocalTranscriptionConfig,
} from "../lib/transcription/service";

const activeJobs = new Map<string, AbortController>();

/**
 * Register cross-platform local transcription IPC channels for the Electron
 * desktop app so macOS, Windows, and Linux builds can run local WhisperX /
 * faster-whisper / whisper.cpp without relying on a Next.js HTTP server.
 */
export function registerTranscriptionIpc(): void {
  ipcMain.handle("transcription:status", (_event, refresh?: unknown) => {
    return getLocalTranscriptionDiagnostics({ refresh: refresh === true });
  });

  ipcMain.handle("transcription:repair", async (_event, targetPath?: unknown) => {
    const pathArg =
      typeof targetPath === "string" && targetPath.trim()
        ? targetPath.trim()
        : undefined;
    return await repairManagedRuntime(pathArg);
  });

  ipcMain.handle("transcription:update-config", (_event, rawPatch?: unknown) => {
    const obj =
      rawPatch && typeof rawPatch === "object"
        ? (rawPatch as Record<string, unknown>)
        : {};
    const sanitized = sanitizeTranscriptionConfig(obj);
    const patch: Record<string, unknown> = {};
    for (const key of [
      "customPythonPath",
      "customBinaryPath",
      "customWhisperCppModelPath",
      "preferredEngine",
      "preferredModel",
      "preferredDevice",
    ] as const) {
      if (key in obj) {
        patch[key] =
          obj[key] === "" || obj[key] === null ? undefined : sanitized[key];
      }
    }
    return updateLocalTranscriptionConfig(patch);
  });

  ipcMain.handle(
    "transcription:transcribe-wav",
    async (
      event,
      jobId: unknown,
      wavData: unknown,
      rawLanguage: unknown
    ) => {
      if (typeof jobId !== "string" || !jobId) {
        return { ok: false, error: "Invalid transcription job id." };
      }
      if (!(wavData instanceof Uint8Array) || wavData.byteLength < 44) {
        return { ok: false, error: "Invalid WAV audio buffer." };
      }
      const language: TranscriptLanguage =
        typeof rawLanguage === "string" && isTranscriptLanguage(rawLanguage)
          ? rawLanguage
          : DEFAULT_TRANSCRIPT_LANGUAGE;

      const controller = new AbortController();
      activeJobs.set(jobId, controller);
      try {
        const result = await transcribeWavLocally({
          wavBytes: wavData,
          language,
          emitProgress: true,
          signal: controller.signal,
          onProgress: (ev) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send("transcription:progress", {
                jobId,
                ...ev,
              });
            }
          },
        });
        return { ok: true, result };
      } catch (err) {
        logTranscriptionDiagnostic("electron:transcription", err);
        if (err instanceof LocalRuntimeUnavailableError) {
          return {
            ok: false,
            code: err.code,
            error: "Transcription couldn't be completed.",
            diagnostics: err.diagnostics,
          };
        }
        return {
          ok: false,
          code: "TRANSCRIPTION_FAILED",
          error: "Transcription couldn't be completed.",
        };
      } finally {
        activeJobs.delete(jobId);
      }
    }
  );

  ipcMain.handle("transcription:cancel", (_event, jobId: unknown) => {
    if (typeof jobId !== "string") return { ok: false };
    const controller = activeJobs.get(jobId);
    if (controller) {
      controller.abort();
      activeJobs.delete(jobId);
    }
    return { ok: true };
  });
}
