"use client";

/**
 * Regenerate Speech (Beta), browser side: reach the local voice engine over
 * Electron IPC on desktop, or the dev server's /api/voice route otherwise.
 * The hosted static web build has neither, so the feature reports itself
 * unavailable there.
 */
import type { VoiceStatusInfo } from "./voice/types";

export interface GeneratedLine {
  wav: Uint8Array;
  /** Seconds of speech (silence trimmed). */
  duration: number;
  engine: string;
  device: string;
}

export class VoiceClientError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "VoiceClientError";
  }
}

const UNAVAILABLE: VoiceStatusInfo = {
  ready: false,
  engine: "chatterbox-multilingual",
  python: null,
  reason: "Regenerate Speech needs the desktop app or the local dev server.",
  setupCommand: "npm run setup:voice",
};

export async function fetchVoiceStatus(refresh = false): Promise<VoiceStatusInfo> {
  const desktop = typeof window !== "undefined" ? window.rescriptDesktop : undefined;
  if (desktop) {
    if (!desktop.voice) return UNAVAILABLE;
    return desktop.voice.getStatus(refresh);
  }
  try {
    const res = await fetch(`/api/voice${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
    if (!res.ok) return UNAVAILABLE;
    return (await res.json()) as VoiceStatusInfo;
  } catch {
    return UNAVAILABLE;
  }
}

/** Start the in-app voice engine install; poll fetchVoiceStatus until `installing` clears. */
export async function installVoiceEngine(): Promise<VoiceStatusInfo> {
  const desktop = typeof window !== "undefined" ? window.rescriptDesktop : undefined;
  if (desktop) {
    if (!desktop.voice) return UNAVAILABLE;
    return desktop.voice.install();
  }
  try {
    const res = await fetch("/api/voice/install", { method: "POST", cache: "no-store" });
    if (!res.ok) return UNAVAILABLE;
    return (await res.json()) as VoiceStatusInfo;
  } catch {
    return UNAVAILABLE;
  }
}

export async function generateLine(
  referenceWav: Uint8Array,
  text: string,
  language: string,
  signal?: AbortSignal
): Promise<GeneratedLine> {
  const desktop = typeof window !== "undefined" ? window.rescriptDesktop : undefined;
  if (desktop?.voice) {
    const res = await desktop.voice.generate(referenceWav, text, language);
    if (!res.ok) throw new VoiceClientError(res.code ?? "failed", res.error);
    return { wav: res.wav, duration: res.duration, engine: res.engine, device: res.device };
  }
  const form = new FormData();
  form.append(
    "reference",
    new Blob([referenceWav.slice().buffer], { type: "audio/wav" }),
    "reference.wav"
  );
  form.append("text", text);
  form.append("language", language);
  const res = await fetch("/api/voice", { method: "POST", body: form, signal });
  if (!res.ok) {
    let body: { error?: string; code?: string } = {};
    try {
      body = await res.json();
    } catch {
      // not JSON
    }
    throw new VoiceClientError(
      body.code ?? "failed",
      body.error ?? "The voice engine couldn't generate this line."
    );
  }
  const wav = new Uint8Array(await res.arrayBuffer());
  return {
    wav,
    duration: Number(res.headers.get("X-Voice-Duration")) || 0,
    engine: res.headers.get("X-Voice-Engine") ?? "chatterbox-multilingual",
    device: res.headers.get("X-Voice-Device") ?? "",
  };
}
