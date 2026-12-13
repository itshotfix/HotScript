import { ipcMain } from "electron";
import {
  generateVoiceLine,
  getVoiceStatus,
  shutdownVoiceEngine,
  startVoiceInstall,
  VoiceEngineError,
} from "../lib/voice/service";

/**
 * Regenerate Speech (Beta) IPC for the desktop app: the same local voice
 * engine the dev server's /api/voice route runs (lib/voice/service.ts).
 */
export function registerVoiceIpc(): void {
  ipcMain.handle("voice:status", (_event, refresh?: unknown) =>
    getVoiceStatus({ refresh: refresh === true })
  );

  ipcMain.handle("voice:install", () => startVoiceInstall());

  ipcMain.handle(
    "voice:generate",
    async (_event, referenceWav: unknown, text: unknown, language: unknown) => {
      if (
        !(referenceWav instanceof Uint8Array) ||
        typeof text !== "string" ||
        typeof language !== "string"
      ) {
        return { ok: false, code: "invalid", error: "Invalid voice request." };
      }
      try {
        const result = await generateVoiceLine({ text, language, referenceWav });
        return { ok: true, ...result };
      } catch (err) {
        console.error("[HotScript:voice]", err);
        const code = err instanceof VoiceEngineError ? err.code : "failed";
        const userFacing =
          err instanceof VoiceEngineError && !["failed", "crashed", "timeout"].includes(code);
        return {
          ok: false,
          code,
          error: userFacing
            ? (err as Error).message
            : "The voice engine couldn't generate this line.",
        };
      }
    }
  );
}

export { shutdownVoiceEngine };
