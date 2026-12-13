/**
 * Detect filled pauses / hesitations / untranscribed speech that ASR dropped
 * from the transcript.
 *
 * Browser worker path calls `insertDisfluencyPlaceholders()` to emit timed
 * `...` markers. The WhisperX path calls `findUncoveredSpeechCandidates()` so
 * omitted speech regions are surfaced strictly for human review rather than
 * auto-deleted as fillers.
 *
 * Pure helpers — takes VAD frame flags directly so tests need no model.
 */
import type { Word } from "./types";
import { VAD_FRAME_SIZE, VAD_SAMPLE_RATE } from "./vad";

/** Marker text for a detected, untranscribed disfluency. */
export const DISFLUENCY_PLACEHOLDER = "...";

/**
 * Minimum uncovered speech (seconds) to emit a candidate. Must sit above
 * Silero's ~150 ms post-speech hangover so word tails aren't mistaken for fillers.
 */
export const MIN_DISFLUENCY_DURATION = 0.3;

/**
 * Trim this much from the start of an uncovered run that abuts a prior word.
 * Absorbs Silero hangover so the candidate tracks the filled pause, not the
 * bleed after the previous token.
 */
const HANGOVER_TRIM_S = 0.12;

export interface DisfluencyOptions {
  frameSize?: number;
  sampleRate?: number;
  minDurationS?: number;
  /** Media duration; candidate ends are clamped to it when > 0. */
  duration?: number;
}

export interface UntranscribedSpeechCandidate {
  key: string;
  start: number;
  end: number;
  beforeText: string;
  afterText: string;
  reason: string;
}

/** Whether `text` is a disfluency placeholder token. */
export function isDisfluencyPlaceholder(text: string): boolean {
  return text.trim() === DISFLUENCY_PLACEHOLDER;
}

/**
 * Convert [startS, endS] speech intervals (e.g. from WhisperX Pyannote VAD)
 * into per-frame boolean flags aligned to `VAD_FRAME_SIZE` / `VAD_SAMPLE_RATE`.
 */
export function speechFramesFromSegments(
  segments: ReadonlyArray<readonly [number, number]>,
  totalSamples: number,
  frameSize = VAD_FRAME_SIZE,
  sampleRate = VAD_SAMPLE_RATE
): boolean[] {
  const n = Math.ceil(totalSamples / frameSize) || 0;
  const frames = new Array<boolean>(n).fill(false);
  if (n === 0 || segments.length === 0) return frames;
  const frameS = frameSize / sampleRate;
  for (const [startS, endS] of segments) {
    if (!Number.isFinite(startS) || !Number.isFinite(endS) || endS <= startS) {
      continue;
    }
    const lo = Math.max(0, Math.floor(startS / frameS));
    const hi = Math.min(n, Math.ceil(endS / frameS));
    for (let i = lo; i < hi; i++) frames[i] = true;
  }
  return frames;
}

/** Contiguous [start, end) runs of uncovered speech, in seconds. */
function uncoveredSpeechRuns(
  words: Word[],
  speechFrames: boolean[],
  frameS: number
): Array<{ start: number; end: number }> {
  if (speechFrames.length === 0) return [];

  const covered = new Uint8Array(speechFrames.length);
  for (const w of words) {
    if (w.deleted) continue;
    const a = Math.max(0, Math.floor(w.start / frameS));
    const b = Math.min(speechFrames.length, Math.ceil(w.end / frameS));
    for (let i = a; i < b; i++) covered[i] = 1;
  }

  const runs: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < speechFrames.length;) {
    if (!speechFrames[i] || covered[i]) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < speechFrames.length && speechFrames[j] && !covered[j]) j++;
    runs.push({ start: i * frameS, end: j * frameS });
    i = j;
  }
  return runs;
}

interface UncoveredSpan {
  start: number;
  end: number;
  prevWordIndex: number;
  nextWordIndex: number;
}

/**
 * Shared uncovered-speech span detector used by both browser-worker placeholder
 * insertion and WhisperX review-only candidate extraction.
 */
function collectUncoveredSpeechSpans(
  sorted: Word[],
  speechFrames: boolean[],
  {
    frameSize = VAD_FRAME_SIZE,
    sampleRate = VAD_SAMPLE_RATE,
    minDurationS = MIN_DISFLUENCY_DURATION,
    duration = 0,
  }: DisfluencyOptions = {}
): { spans: UncoveredSpan[]; kept: Word[] } {
  const kept = sorted.filter((w) => !w.deleted);
  if (speechFrames.length === 0) return { spans: [], kept };

  const frameS = frameSize / sampleRate;
  const maxT = duration > 0 ? duration : Infinity;
  const runs = uncoveredSpeechRuns(sorted, speechFrames, frameS);
  if (runs.length === 0) return { spans: [], kept };

  const byEnd = kept.map((w, i) => ({ end: w.end, index: i })).sort((a, b) => a.end - b.end);

  let endPtr = 0;
  let prevIndex = -1;
  let nextPtr = 0;
  const spans: UncoveredSpan[] = [];

  for (const run of runs) {
    let start = run.start;
    let end = Math.min(run.end, maxT);

    const endLimit = start + frameS;
    while (endPtr < byEnd.length && byEnd[endPtr].end <= endLimit) {
      if (byEnd[endPtr].index > prevIndex) prevIndex = byEnd[endPtr].index;
      endPtr++;
    }
    const prevEnd = prevIndex >= 0 ? kept[prevIndex].end : null;
    if (prevEnd !== null && start - prevEnd <= frameS + 1e-4) {
      start = Math.min(end, start + HANGOVER_TRIM_S);
    }

    const startLimit = start - frameS;
    while (nextPtr < kept.length && kept[nextPtr].start < startLimit) nextPtr++;
    const nextWordIndex = nextPtr < kept.length ? nextPtr : -1;
    if (nextWordIndex >= 0) end = Math.min(end, kept[nextWordIndex].start);

    if (end - start < minDurationS - 1e-4) continue;
    if (start >= maxT - 1e-4) continue;

    spans.push({
      start,
      end,
      prevWordIndex: prevIndex,
      nextWordIndex,
    });
  }

  return { spans, kept };
}

/**
 * Insert `...` words over VAD speech that no transcript token covers.
 * Returns a new array (re-indexed); input is untouched. No-op when there are
 * no speech frames or nothing qualifies.
 */
export function insertDisfluencyPlaceholders(
  words: Word[],
  speechFrames: boolean[],
  options: DisfluencyOptions = {}
): Word[] {
  if (speechFrames.length === 0) return words;
  const sorted = words.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const { spans } = collectUncoveredSpeechSpans(sorted, speechFrames, options);
  if (spans.length === 0) return words;

  const placeholders: Word[] = spans.map((span) => ({
    id: -1,
    text: DISFLUENCY_PLACEHOLDER,
    start: span.start,
    end: span.end,
    speaker: 0,
    deleted: false,
  }));

  const merged = [...sorted, ...placeholders].sort((a, b) => a.start - b.start || a.end - b.end);
  return merged.map((w, i) => (w.id === i ? w : { ...w, id: i }));
}

/**
 * Extract review-only candidates for uncovered speech regions (e.g. from WhisperX
 * where ASR may omit an audible hesitation OR a real spoken word). Never
 * modifies `words` and never marks regions for automatic deletion.
 */
export function findUncoveredSpeechCandidates(
  words: Word[],
  speechFrames: boolean[],
  options: DisfluencyOptions = {}
): UntranscribedSpeechCandidate[] {
  if (speechFrames.length === 0) return [];
  const sorted = words.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const { spans, kept } = collectUncoveredSpeechSpans(sorted, speechFrames, options);

  return spans.map((span, idx) => {
    const beforeWords =
      span.prevWordIndex >= 0
        ? kept
            .slice(Math.max(0, span.prevWordIndex - 2), span.prevWordIndex + 1)
            .map((w) => w.text)
            .join(" ")
        : "";
    const afterWords =
      span.nextWordIndex >= 0
        ? kept
            .slice(span.nextWordIndex, Math.min(kept.length, span.nextWordIndex + 3))
            .map((w) => w.text)
            .join(" ")
        : "";
    const start = Math.round(span.start * 1000) / 1000;
    const end = Math.round(span.end * 1000) / 1000;
    return {
      key: `untranscribed-${idx}-${start.toFixed(3)}-${end.toFixed(3)}`,
      start,
      end,
      beforeText: beforeWords,
      afterText: afterWords,
      reason: "Possible hesitation / untranscribed speech — review required.",
    };
  });
}

/**
 * Review-only candidates for single words far longer than any spoken word
 * ("आप" lasting 10 s). ASR sometimes skips speech it judges repetitive (a
 * retake) and stretches the next word over it, which hides that speech from
 * the editor. Thresholds match scripts/whisperx_transcribe.py, which tries to
 * re-transcribe such words first; whatever is still oversized is flagged.
 */
export function findOversizedWordCandidates(words: Word[]): UntranscribedSpeechCandidate[] {
  const sorted = words.filter((w) => !w.deleted).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: UntranscribedSpeechCandidate[] = [];
  sorted.forEach((w, i) => {
    const letters = Array.from(w.text.normalize("NFC")).filter((ch) => /\p{L}/u.test(ch)).length;
    // A word plus an absorbed pause stays under this; hidden speech is far over.
    const limit = Math.max(3.0, 1.0 + 0.12 * Math.max(1, letters) + 1.5);
    if (w.end - w.start <= limit) return;
    const start = Math.round(w.start * 1000) / 1000;
    const end = Math.round(w.end * 1000) / 1000;
    out.push({
      key: `oversized-${w.id}-${start.toFixed(3)}-${end.toFixed(3)}`,
      start,
      end,
      beforeText: sorted
        .slice(Math.max(0, i - 2), i + 1)
        .map((x) => x.text)
        .join(" "),
      afterText: sorted
        .slice(i + 1, i + 4)
        .map((x) => x.text)
        .join(" "),
      reason: `"${w.text}" lasts ${(w.end - w.start).toFixed(1)} s — it may hide untranscribed speech (often a retake). Review required.`,
    });
  });
  return out;
}
