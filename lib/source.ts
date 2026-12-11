import { isModelId, type ModelId } from "./models";
import { isElectron } from "./platform";

/**
 * How the transcript is obtained on the upload screen:
 * a local speech model id, local WhisperX backend, or an imported caption file.
 */
export type TranscriptSource = ModelId | "import" | "whisperx";

const SOURCE_STORAGE_KEY = "hotscript.transcript-source";

export function isTranscriptSource(value: unknown): value is TranscriptSource {
  return isModelId(value) || value === "import" || value === "whisperx";
}

/**
 * Default speech backend: local WhisperX / faster-whisper engine when running
 * on a local Next.js server or Electron build with the transcription bridge,
 * falling back to browser Whisper Base in static browser-only builds.
 */
export function hasLocalTranscriptionBackend(): boolean {
  if (!isElectron) return true;
  return typeof window !== "undefined" && Boolean(window.rescriptDesktop?.transcription);
}

export function defaultTranscriptSource(): TranscriptSource {
  return isElectron ? "base" : "whisperx";
}

export function loadSourcePreference(): TranscriptSource {
  const fallback = defaultTranscriptSource();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(SOURCE_STORAGE_KEY);
    if (raw === "whisperx" && hasLocalTranscriptionBackend()) return "whisperx";
    if (isModelId(raw)) return raw;
  } catch {
    // private mode / disabled storage
  }
  return fallback;
}

export function saveSourcePreference(source: TranscriptSource) {
  if (typeof window === "undefined" || source === "import") return;
  try {
    window.localStorage.setItem(SOURCE_STORAGE_KEY, source);
  } catch {
    // private mode / disabled storage
  }
}
