/**
 * Speaker detection for the desktop (Python) engine.
 *
 * faster-whisper / WhisperX return no speakers, so every word used to land on
 * speaker 0. This runs scripts/diarize_speakers.py (pyannote segmentation 3.0
 * on onnxruntime, the same model the browser engine uses) with the managed
 * venv's Python, then reuses the browser engine's stitching and word
 * labelling from lib/diarize.ts. Any failure leaves the words as they were.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  assignSpeakers,
  stitchDiarizationWindows,
  type DiarizationSegment,
  type DiarizationWindow,
} from "../diarize";

export const SPEAKER_SCRIPT = "diarize_speakers.py";

/** Parse the script's JSON, dropping anything malformed. */
export function parseSpeakerWindows(json: unknown): DiarizationWindow[] {
  const windows = (json as { windows?: unknown })?.windows;
  if (!Array.isArray(windows)) return [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const out: DiarizationWindow[] = [];
  for (const w of windows) {
    const offsetS = num((w as DiarizationWindow)?.offsetS);
    const durationS = num((w as DiarizationWindow)?.durationS);
    const segs = (w as DiarizationWindow)?.segments;
    if (offsetS === null || durationS === null || !Array.isArray(segs)) continue;
    const segments: DiarizationSegment[] = [];
    for (const s of segs) {
      const id = num(s?.id);
      const start = num(s?.start);
      const end = num(s?.end);
      if (id === null || start === null || end === null || end <= start) continue;
      segments.push({ id, start, end, confidence: num(s?.confidence) ?? 0 });
    }
    out.push({ offsetS, durationS, segments });
  }
  return out;
}

/**
 * Label `words` (in place) from stitched speaker segments. Returns how many
 * distinct speakers were assigned.
 */
export function labelSpeakers(
  words: Array<{ start: number; end: number; speaker: number }>,
  windows: DiarizationWindow[]
): number {
  const segments = stitchDiarizationWindows(windows);
  assignSpeakers(words, segments);
  return new Set(words.map((w) => w.speaker)).size;
}

export async function detectSpeakers(params: {
  pythonExe: string;
  scriptsDir: string;
  inputWavPath: string;
  outputJsonPath: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<DiarizationWindow[]> {
  const script = path.join(params.scriptsDir, SPEAKER_SCRIPT);
  if (!existsSync(script)) throw new Error(`${SPEAKER_SCRIPT} not found in ${params.scriptsDir}`);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      params.pythonExe,
      [script, params.inputWavPath, "--output-json", params.outputJsonPath],
      { windowsHide: true, shell: false, env: { ...process.env, PYTHONIOENCODING: "utf-8" } }
    );
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (c: string) => {
      stderr = (stderr + c).slice(-8000);
    });
    const timer = setTimeout(() => child.kill(), params.timeoutMs ?? 10 * 60_000);
    const onAbort = () => child.kill();
    params.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${SPEAKER_SCRIPT} exited with ${code}`));
    });
  });
  return parseSpeakerWindows(JSON.parse(await readFile(params.outputJsonPath, "utf8")));
}
