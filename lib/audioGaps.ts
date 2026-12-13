/**
 * Audio-aware silences, breaths and short untranscribed fillers.
 *
 * Word timestamps alone miss most of these: forced alignment often stretches
 * a word's edge over the pause or breath beside it, so the "gap" between two
 * words looks shorter than the quiet really is, and a breath attached to a
 * word is never cut. This module keeps a small per-10 ms summary of the audio
 * (level and zero-crossing rate — a few hundred KB for an hour, computed once
 * when the audio is decoded; the raw PCM is not kept) and uses it to:
 *
 * - find where speech really starts and ends inside each word's span,
 * - cut the quiet *and* breaths between words (a breath is noisy, unvoiced and
 *   quieter than speech: many zero crossings, level between the room's floor
 *   and the voice), and
 * - flag short voiced sounds no word covers ("uh", "अ", "हम्म") as possible
 *   fillers, down to {@link MIN_ACOUSTIC_FILLER_S}.
 */
import { getCutRanges, isWordCutOut } from "./edits";
import { SILENCE_PAD } from "./silences";
import type { UntranscribedSpeechCandidate } from "./disfluencies";
import type { ManualCut, TimeRange, Word } from "./types";

export const AUDIO_FRAME_S = 0.01;

export interface AudioFrames {
  /** Seconds per frame. */
  frameS: number;
  /** Level per frame in dBFS, rounded, clamped to [-100, 0]. */
  db: Int8Array;
  /** Zero crossings per 1000 samples, clamped to 255. */
  zcr: Uint8Array;
  /** Level below which a frame is quiet (room noise). */
  silenceDb: number;
  /** Level from which a frame is clearly voice. */
  voiceDb: number;
  /** Noisy (many-crossing) frames below this level are breath, not a sibilant. */
  breathDb: number;
}

/** Pause length (seconds) the audio-aware silence cut removes. */
export const MIN_AUDIO_SILENCE_S = 0.2;
/** Shortest untranscribed voiced sound offered as a possible filler. */
export const MIN_ACOUSTIC_FILLER_S = 0.12;
/** Longest one: past this it is probably untranscribed words, not a filler. */
export const MAX_ACOUSTIC_FILLER_S = 1.2;
/** Noise in a word's edge must last this long before the edge is moved. */
const MIN_EDGE_TRIM_S = 0.15;
/**
 * Crossings per 1000 samples above which a quiet frame is breath / hiss
 * rather than a soft voiced sound. Voice sits well under ~120 at 16 kHz
 * (fundamental + formants); breath noise is broadband and sits far above.
 */
const BREATH_ZCR = 140;
/** Frames at or under this level are digital silence, not room noise. */
const DIGITAL_SILENCE_DB = -90;

function percentile(sorted: Int8Array, p: number): number {
  if (sorted.length === 0) return -100;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
}

/** Summarise mono PCM into 10 ms level / zero-crossing frames. */
export function buildAudioFrames(audio: Float32Array, sampleRate: number): AudioFrames {
  const hop = Math.max(1, Math.round(sampleRate * AUDIO_FRAME_S));
  const n = Math.floor(audio.length / hop);
  const db = new Int8Array(n);
  const zcr = new Uint8Array(n);
  for (let f = 0; f < n; f++) {
    const start = f * hop;
    let sum = 0;
    let crossings = 0;
    let prev = audio[start];
    for (let i = start; i < start + hop; i++) {
      const x = audio[i];
      sum += x * x;
      if (x >= 0 !== prev >= 0) crossings++;
      prev = x;
    }
    const rms = Math.sqrt(sum / hop);
    const level = rms > 1e-5 ? 20 * Math.log10(rms) : -100;
    db[f] = Math.max(-100, Math.min(0, Math.round(level)));
    zcr[f] = Math.min(255, Math.round((crossings * 1000) / hop));
  }
  // The room's floor and the voice's typical level, from the recording itself
  // so quiet phone audio and hot studio audio both work. Digital silence
  // (padding an export or a muted stretch adds) is left out of the floor, or
  // the room's own noise would sit above it and read as voice.
  const live = db.filter((v) => v > DIGITAL_SILENCE_DB);
  const sorted = (live.length >= Math.max(10, db.length * 0.05) ? live : Int8Array.from(db)).sort();
  const floor = percentile(sorted, 0.1);
  const voice = percentile(sorted, 0.9);
  const span = Math.max(0, voice - floor);
  const silenceDb = floor + Math.min(15, Math.max(6, span * 0.2));
  const voiceDb = Math.max(silenceDb + 6, floor + span * 0.45);
  // Breath is typically 15–30 dB under the voice; a sibilant ("s", "श") is
  // just as noisy but much louder, so only quiet noise counts as breath.
  const breathDb = Math.max(voiceDb, voice - 12);
  return { frameS: AUDIO_FRAME_S, db, zcr, silenceDb, voiceDb, breathDb };
}

type FrameKind = "silence" | "breath" | "voice";

function frameKind(frames: AudioFrames, f: number): FrameKind {
  const level = frames.db[f];
  if (level < frames.silenceDb) return "silence";
  if (level < frames.breathDb && frames.zcr[f] >= BREATH_ZCR) return "breath";
  return "voice";
}

const toFrame = (frames: AudioFrames, t: number) =>
  Math.max(0, Math.min(frames.db.length, Math.round(t / frames.frameS)));

/**
 * Where speech really is inside a word's timestamps: its edges move in past
 * any silence or breath at least {@link MIN_EDGE_TRIM_S} long. A word with no
 * voiced frame at all keeps its timestamps (the audio summary can't judge it).
 */
export function speechExtent(word: Word, frames: AudioFrames): { start: number; end: number } {
  const f0 = toFrame(frames, word.start);
  const f1 = toFrame(frames, word.end);
  let a = f0;
  while (a < f1 && frameKind(frames, a) !== "voice") a++;
  let b = f1;
  while (b > a && frameKind(frames, b - 1) !== "voice") b--;
  if (a >= b) return { start: word.start, end: word.end };
  const minTrim = Math.round(MIN_EDGE_TRIM_S / frames.frameS);
  // Never move an edge past the word's midpoint: captions and the transcript
  // treat a word whose midpoint is cut as gone, and a word must not vanish
  // because the aligner smeared it over a long pause.
  const mid = (word.start + word.end) / 2;
  const start = a - f0 >= minTrim ? Math.min(a * frames.frameS, mid) : word.start;
  const end = f1 - b >= minTrim ? Math.max(b * frames.frameS, mid) : word.end;
  return { start, end };
}

/**
 * Silences and breaths to cut, using the audio. Same contract as
 * `findSilenceRanges` (uncut pauses at least `minDuration` long, padded beside
 * speech), but the pauses run between where speech really stops and starts,
 * and a pause holding only breath counts as silence.
 */
export function findAudioSilenceRanges(
  words: Word[],
  duration: number,
  frames: AudioFrames,
  manualCuts: ManualCut[] = [],
  minDuration = MIN_AUDIO_SILENCE_S,
  pad = SILENCE_PAD
): TimeRange[] {
  if (duration <= 0) return [];
  const cuts = getCutRanges(words, duration, manualCuts);
  const kept = words
    .filter((w) => !isWordCutOut(w, cuts))
    .map((w) => speechExtent(w, frames))
    .sort((a, b) => a.start - b.start);

  // Quiet stretches between speech, before any cut is taken out.
  const gaps: Array<{ start: number; end: number; atStart: boolean; atEnd: boolean }> = [];
  let cursor = 0;
  let prevSpeech = false;
  for (const w of kept) {
    if (w.start > cursor + 1e-4)
      gaps.push({ start: cursor, end: w.start, atStart: prevSpeech, atEnd: true });
    cursor = Math.max(cursor, w.end);
    prevSpeech = true;
  }
  if (duration > cursor + 1e-4)
    gaps.push({ start: cursor, end: duration, atStart: prevSpeech, atEnd: false });

  const out: TimeRange[] = [];
  for (const gap of gaps) {
    // Untranscribed voice inside a gap (a filler, a laugh) is not silence:
    // split the gap around it so it stays for the filler review.
    for (const quiet of quietPieces(frames, gap.start, gap.end)) {
      for (const part of subtract(quiet, cuts)) {
        if (part.end - part.start < minDuration - 1e-4) continue;
        const padStart = Math.abs(part.start - gap.start) > 1e-4 || gap.atStart;
        const padEnd = Math.abs(part.end - gap.end) > 1e-4 || gap.atEnd;
        const start = part.start + (padStart && part.start > 1e-4 ? pad : 0);
        const end = part.end - (padEnd && part.end < duration - 1e-4 ? pad : 0);
        if (end - start > 1e-4) out.push({ start, end });
      }
    }
  }
  return out;
}

/** Pieces of [start, end) that hold no voiced run of {@link MIN_ACOUSTIC_FILLER_S} or more. */
function quietPieces(frames: AudioFrames, start: number, end: number): TimeRange[] {
  const voiced = voicedRuns(frames, start, end, MIN_ACOUSTIC_FILLER_S);
  const out: TimeRange[] = [];
  let cursor = start;
  for (const v of voiced) {
    if (v.start > cursor) out.push({ start: cursor, end: v.start });
    cursor = Math.max(cursor, v.end);
  }
  if (end > cursor) out.push({ start: cursor, end });
  return out;
}

/** Voiced runs at least `minS` long inside [start, end). */
function voicedRuns(frames: AudioFrames, start: number, end: number, minS: number): TimeRange[] {
  const f0 = toFrame(frames, start);
  const f1 = toFrame(frames, end);
  const minFrames = Math.round(minS / frames.frameS);
  const out: TimeRange[] = [];
  let runStart = -1;
  // Allow 30 ms dips inside a run (a vowel's level wobbles).
  let lastVoice = -1;
  for (let f = f0; f <= f1; f++) {
    const voiced = f < f1 && frameKind(frames, f) === "voice";
    if (voiced) {
      if (runStart < 0) runStart = f;
      lastVoice = f;
    } else if (runStart >= 0 && (f >= f1 || f - lastVoice > 3)) {
      if (lastVoice + 1 - runStart >= minFrames) {
        out.push({ start: runStart * frames.frameS, end: (lastVoice + 1) * frames.frameS });
      }
      runStart = -1;
    }
  }
  return out;
}

function subtract(range: TimeRange, cuts: TimeRange[]): TimeRange[] {
  let parts = [range];
  for (const c of cuts) {
    parts = parts.flatMap((p) => {
      if (c.end <= p.start + 1e-4 || c.start >= p.end - 1e-4) return [p];
      const o: TimeRange[] = [];
      if (c.start > p.start + 1e-4) o.push({ start: p.start, end: c.start });
      if (c.end < p.end - 1e-4) o.push({ start: c.end, end: p.end });
      return o;
    });
  }
  return parts;
}

/**
 * Short voiced sounds no word covers: "uh", "अ", "हम्म" between words. Offered
 * as possible fillers (never cut without review). `existing` candidates
 * (from transcription-time VAD) are not repeated.
 */
export function findAcousticFillerCandidates(
  words: Word[],
  duration: number,
  frames: AudioFrames,
  existing: UntranscribedSpeechCandidate[] = []
): UntranscribedSpeechCandidate[] {
  const sorted = words.slice().sort((a, b) => a.start - b.start);
  const extents = sorted.map((w) => speechExtent(w, frames));
  const out: UntranscribedSpeechCandidate[] = [];
  const text = (w: Word | undefined) => (w ? w.text : "");
  for (let k = 0; k <= sorted.length; k++) {
    const gapStart = k === 0 ? 0 : extents[k - 1].end;
    const gapEnd = k === sorted.length ? duration : extents[k].start;
    if (gapEnd - gapStart < MIN_ACOUSTIC_FILLER_S) continue;
    for (const run of voicedRuns(frames, gapStart, gapEnd, MIN_ACOUSTIC_FILLER_S)) {
      const len = run.end - run.start;
      if (len > MAX_ACOUSTIC_FILLER_S) continue;
      // Keep clear of the neighbouring words' own decay.
      if (run.start - gapStart < 0.04 && k > 0) continue;
      if (gapEnd - run.end < 0.02 && k < sorted.length) continue;
      if (existing.some((c) => c.start < run.end && run.start < c.end)) continue;
      out.push({
        key: `acoustic-${run.start.toFixed(2)}`,
        start: run.start,
        end: run.end,
        beforeText: text(sorted[k - 1]),
        afterText: text(sorted[k]),
        reason: `Short voiced sound with no word (${Math.round(len * 1000)} ms)`,
      });
    }
  }
  return out;
}

/**
 * `existing` untranscribed-speech candidates plus the acoustic ones, in time
 * order. Without an audio summary (audio not decoded yet) it is `existing`.
 */
export function withAcousticFillers(
  words: Word[],
  duration: number,
  frames: AudioFrames | null,
  existing: UntranscribedSpeechCandidate[]
): UntranscribedSpeechCandidate[] {
  if (!frames || words.length === 0) return existing;
  const extra = findAcousticFillerCandidates(words, duration, frames, existing);
  if (extra.length === 0) return existing;
  return [...existing, ...extra].sort((a, b) => a.start - b.start);
}
