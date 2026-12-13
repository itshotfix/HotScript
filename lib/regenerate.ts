/**
 * Regenerate Speech (Beta): rewrite a spoken line and replace its audio with
 * the same speaker's cloned voice, generated on this computer.
 *
 * Everything here is pure (no store, no DOM) so it can be unit-tested and
 * shared by playback, export and the transcript UI.
 *
 * Model of an edit: a `Regeneration` owns a slot [start, end) of ORIGINAL
 * media time. Inside that slot the original audio is replaced by `audio`; the
 * video frames are untouched (lips won't match, same as Rescript). Because the
 * slot lives in original-media time like every other edit, cuts, restores,
 * per-clip speed and export all keep working without a second timeline.
 *
 * `audio` is mono 16-bit PCM WAV, exactly `(end - start) * stretch` seconds
 * long: speech that fits is padded with silence to the slot length
 * (stretch = 1); speech slightly longer than the room available is kept whole
 * and played `stretch`× faster with pitch kept (browser preservesPitch on
 * playback, ffmpeg atempo on export).
 */

import type { TranscriptLanguage } from "./languages";
import type { TimeRange, Word } from "./types";

export interface Regeneration {
  id: string;
  /** Original-media seconds the regenerated audio replaces. */
  start: number;
  end: number;
  /** The text that was spoken. */
  text: string;
  speaker: number;
  /** Voice-model language code the line was generated in (e.g. "hi"). */
  voiceLanguage: VoiceLanguage;
  /** Engine that produced it, for the record (e.g. "chatterbox-multilingual"). */
  engine: string;
  /** Mono PCM16 WAV, `(end - start) * stretch` seconds long. */
  audio: Blob;
  /** ≥ 1. Played this much faster (pitch kept) to fit the slot. */
  stretch: number;
  /** The words this line replaced, restored by "Restore original". */
  originalWords: Word[];
  createdAt: number;
}

// ── Languages ────────────────────────────────────────────────────────────────

/** Language codes the voice engine can speak. */
export type VoiceLanguage = "hi" | "en" | "es" | "fr" | "de" | "pt" | "zh" | "sv";

/**
 * Transcript language → voice language. Only languages listed here offer
 * Regenerate; every other language (Marathi, Urdu, Bengali, Tamil…, and
 * auto-detect) hides the action instead of speaking the wrong language.
 *
 * Hinglish speaks through the Hindi voice: Chatterbox's Hindi model reads the
 * Latin-script English words of a Hinglish transcript as English.
 */
export const VOICE_LANGUAGE_FOR: Partial<Record<TranscriptLanguage, VoiceLanguage>> = {
  hinglish: "hi",
  hi: "hi",
  en: "en",
  es: "es",
  fr: "fr",
  de: "de",
  pt: "pt",
  zh: "zh",
  sv: "sv",
};

export function voiceLanguageFor(language: TranscriptLanguage): VoiceLanguage | null {
  return VOICE_LANGUAGE_FOR[language] ?? null;
}

export function isVoiceLanguage(value: unknown): value is VoiceLanguage {
  return (
    typeof value === "string" && (Object.values(VOICE_LANGUAGE_FOR) as string[]).includes(value)
  );
}

// ── Limits ───────────────────────────────────────────────────────────────────

/** Longest line one generation may cover (selection span and typed text). */
export const MAX_LINE_SECONDS = 20;
export const MAX_TEXT_CHARS = 300;
/** Above this speed-up the line is flagged as rushed. */
export const WARN_STRETCH = 1.15;
/** Above this it is refused: shorten the text or select more words. */
export const MAX_STRETCH = 1.5;
/** Room the regenerated line may take from the pause after the selection. */
export const MAX_EXTEND_SECONDS = 2;
/** Gap kept before the next word when extending into a pause. */
const NEXT_WORD_GUARD = 0.05;
/** Voice reference: aim for this much clean speech, refuse below the minimum. */
export const REFERENCE_TARGET_SECONDS = 10;
export const REFERENCE_MIN_SECONDS = 4;
export const REFERENCE_MAX_SECONDS = 12;
/** A pause longer than this ends a reference window. */
const REFERENCE_MAX_GAP = 0.6;

const EPS = 1e-4;

// ── Selection ────────────────────────────────────────────────────────────────

export type SelectionProblem =
  "empty" | "deleted" | "multiple-speakers" | "crosses-cut" | "too-long";

export interface RegenerateTarget {
  /** Index range in `words` (inclusive). */
  from: number;
  to: number;
  speaker: number;
  /** The selected words' span. */
  start: number;
  end: number;
  /** Furthest the new line may run: into the pause after it, never past the next word or cut. */
  maxEnd: number;
  /** Selected text, prefilled in the editor box. */
  text: string;
  /** An existing regeneration the selection overlaps; it gets replaced. */
  replaces: Regeneration[];
}

/**
 * Check a transcript selection and work out the slot it may fill.
 * Overlapping an earlier regeneration widens the selection to cover all of it,
 * so one line never ends up half-old, half-new.
 */
export function resolveRegenerateTarget(
  words: Word[],
  selectedIds: number[],
  cuts: TimeRange[],
  regenerations: Regeneration[],
  duration: number
): { ok: true; target: RegenerateTarget } | { ok: false; problem: SelectionProblem } {
  const idSet = new Set(selectedIds);
  let from = -1;
  let to = -1;
  words.forEach((w, i) => {
    if (!idSet.has(w.id)) return;
    if (from < 0) from = i;
    to = i;
  });
  if (from < 0) return { ok: false, problem: "empty" };

  // Widen to whole regenerations the selection touches.
  const replaces: Regeneration[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    const start = words[from].start;
    const end = words[to].end;
    for (const r of regenerations) {
      if (replaces.includes(r)) continue;
      if (r.start < end - EPS && r.end > start + EPS) {
        replaces.push(r);
        while (from > 0 && words[from - 1].end > r.start + EPS) from--;
        while (to < words.length - 1 && words[to + 1].start < r.end - EPS) to++;
        changed = true;
      }
    }
  }

  const slice = words.slice(from, to + 1);
  if (slice.some((w) => w.deleted)) return { ok: false, problem: "deleted" };
  const speaker = slice[0].speaker;
  if (slice.some((w) => w.speaker !== speaker)) {
    return { ok: false, problem: "multiple-speakers" };
  }
  const start = Math.min(slice[0].start, ...replaces.map((r) => r.start));
  const end = Math.max(slice[slice.length - 1].end, ...replaces.map((r) => r.end));
  if (cuts.some((c) => c.start < end - EPS && c.end > start + EPS)) {
    return { ok: false, problem: "crosses-cut" };
  }
  if (end - start > MAX_LINE_SECONDS) return { ok: false, problem: "too-long" };

  // Room after the line: up to the next word, the next cut or the end.
  let maxEnd = Math.min(duration, end + MAX_EXTEND_SECONDS);
  const next = words[to + 1];
  if (next) maxEnd = Math.min(maxEnd, Math.max(end, next.start - NEXT_WORD_GUARD));
  for (const c of cuts) {
    if (c.start >= end - EPS) {
      maxEnd = Math.min(maxEnd, c.start);
      break;
    }
  }
  for (const r of regenerations) {
    if (!replaces.includes(r) && r.start >= end - EPS) maxEnd = Math.min(maxEnd, r.start);
  }
  maxEnd = Math.max(end, maxEnd);

  return {
    ok: true,
    target: {
      from,
      to,
      speaker,
      start,
      end,
      maxEnd,
      text: slice.map((w) => w.text).join(" "),
      replaces,
    },
  };
}

// ── Fitting ──────────────────────────────────────────────────────────────────

export type FitStatus = "fits" | "rushed" | "too-long";

export interface FitPlan {
  status: FitStatus;
  /** Slot length on the timeline (original-media seconds). */
  slot: number;
  /** ≥ 1: playback speed-up needed to fit. */
  stretch: number;
}

/**
 * Where a generated line of `speech` seconds goes. In order: use the selected
 * span (padding with silence if short), extend into the pause after it, and
 * only then speed it up — flagged above WARN_STRETCH, refused above MAX_STRETCH.
 */
export function planFit(speech: number, span: number, room: number): FitPlan {
  const minSlot = Math.max(span, 0.05);
  const maxSlot = Math.max(room, minSlot);
  if (speech <= minSlot + EPS) return { status: "fits", slot: minSlot, stretch: 1 };
  if (speech <= maxSlot + EPS) return { status: "fits", slot: speech, stretch: 1 };
  const stretch = speech / maxSlot;
  if (stretch > MAX_STRETCH + EPS) return { status: "too-long", slot: maxSlot, stretch };
  return { status: stretch > WARN_STRETCH + EPS ? "rushed" : "fits", slot: maxSlot, stretch };
}

/**
 * Rough speech length for `text` before generating, from the speaker's own
 * pace in the transcript (characters per second). Drives the fit meter.
 */
export function estimateSpeechSeconds(text: string, charsPerSecond: number): number {
  const chars = [...text.replace(/\s+/g, " ").trim()].length;
  const cps = Number.isFinite(charsPerSecond) && charsPerSecond > 1 ? charsPerSecond : 12;
  return chars / cps;
}

/** The speaker's pace in characters per second over their kept words. */
export function speakerCharsPerSecond(words: Word[], speaker: number): number {
  let chars = 0;
  let seconds = 0;
  for (const w of words) {
    if (w.deleted || w.speaker !== speaker) continue;
    const d = w.end - w.start;
    if (d <= 0 || d > 3) continue;
    chars += [...w.text].length + 1;
    seconds += d;
  }
  return seconds > 1 ? chars / seconds : 12;
}

// ── Voice reference ──────────────────────────────────────────────────────────

export interface ReferenceWindow {
  start: number;
  end: number;
  text: string;
}

/**
 * Pick the speaker's cleanest continuous stretch of speech to clone the voice
 * from: kept words only, no pauses over REFERENCE_MAX_GAP, no filler words, no
 * regenerated audio, scored by length (closest to REFERENCE_TARGET_SECONDS)
 * and how much of it is speech rather than pause. Null when the speaker has
 * less than REFERENCE_MIN_SECONDS of clean speech.
 */
export function pickReferenceWindow(
  words: Word[],
  speaker: number,
  isFiller: (text: string) => boolean,
  regenerations: Regeneration[] = []
): ReferenceWindow | null {
  const usable = (w: Word) =>
    !w.deleted &&
    w.speaker === speaker &&
    !w.regenId &&
    w.end > w.start &&
    !isFiller(w.text) &&
    !regenerations.some((r) => w.start < r.end && w.end > r.start);

  // Split the speaker's words into runs with no long pauses or unusable words.
  const runs: Word[][] = [];
  let run: Word[] = [];
  for (const w of words) {
    const last = run[run.length - 1];
    if (!usable(w) || (last && w.start - last.end > REFERENCE_MAX_GAP)) {
      if (run.length) runs.push(run);
      run = usable(w) ? [w] : [];
      continue;
    }
    run.push(w);
  }
  if (run.length) runs.push(run);

  let best: { win: ReferenceWindow; score: number } | null = null;
  for (const r of runs) {
    // Slide a window over the run: every start word, longest end ≤ max length.
    for (let i = 0; i < r.length; i++) {
      let j = i;
      while (j + 1 < r.length && r[j + 1].end - r[i].start <= REFERENCE_MAX_SECONDS) j++;
      const start = r[i].start;
      const end = r[j].end;
      const length = end - start;
      if (length < REFERENCE_MIN_SECONDS) continue;
      let speech = 0;
      for (let k = i; k <= j; k++) speech += r[k].end - r[k].start;
      const density = speech / length;
      const closeness =
        1 - Math.min(1, Math.abs(length - REFERENCE_TARGET_SECONDS) / REFERENCE_TARGET_SECONDS);
      const score = density * 0.6 + closeness * 0.4;
      if (!best || score > best.score + 1e-9) {
        best = {
          score,
          win: {
            start,
            end,
            text: r
              .slice(i, j + 1)
              .map((w) => w.text)
              .join(" "),
          },
        };
      }
    }
  }
  return best?.win ?? null;
}

// ── Applying / restoring ─────────────────────────────────────────────────────

/** Tokens of the typed line, as transcript words. */
export function tokenize(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/**
 * Words for the regenerated line, spread over [start, start + speechSeconds)
 * in proportion to their length (the slot's padding stays wordless).
 */
export function buildRegeneratedWords(
  tokens: string[],
  start: number,
  speechSeconds: number,
  speaker: number,
  regenId: string,
  firstId: number
): Word[] {
  const span = Math.max(0.05, speechSeconds);
  const total = tokens.reduce((a, t) => a + [...t].length, 0) || 1;
  let cursor = start;
  let id = firstId;
  const out = tokens.map((t) => {
    const d = (span * [...t].length) / total;
    const w: Word = {
      id: id++,
      text: t,
      start: cursor,
      end: cursor + d,
      speaker,
      deleted: false,
      regenId,
    };
    cursor = w.end;
    return w;
  });
  if (out.length) out[out.length - 1].end = start + span;
  return out;
}

/**
 * Replace words[from..to] with the regenerated line and record it.
 * Earlier regenerations it covers are folded in: their original words become
 * this one's, so "Restore original" always goes back to the real recording.
 */
export function applyRegeneration(
  words: Word[],
  regenerations: Regeneration[],
  target: Pick<RegenerateTarget, "from" | "to" | "replaces">,
  regen: Omit<Regeneration, "originalWords">,
  speechSeconds: number
): { words: Word[]; regenerations: Regeneration[] } {
  const covered = words.slice(target.from, target.to + 1);
  const replacedIds = new Set(target.replaces.map((r) => r.id));
  const originals: Word[] = [];
  for (const w of covered) {
    if (w.regenId && replacedIds.has(w.regenId)) continue;
    originals.push(w);
  }
  for (const r of target.replaces) originals.push(...r.originalWords);
  originals.sort((a, b) => a.start - b.start || a.id - b.id);

  const nextId = words.reduce((m, w) => Math.max(m, w.id), 0) + 1;
  const firstId = Math.max(
    nextId,
    originals.reduce((m, w) => Math.max(m, w.id), 0) + 1,
    ...regenerations.flatMap((r) => r.originalWords.map((w) => w.id + 1))
  );
  const fresh = buildRegeneratedWords(
    tokenize(regen.text),
    regen.start,
    Math.min(speechSeconds / regen.stretch, regen.end - regen.start),
    regen.speaker,
    regen.id,
    firstId
  );
  const record: Regeneration = { ...regen, originalWords: originals };
  return {
    words: [...words.slice(0, target.from), ...fresh, ...words.slice(target.to + 1)],
    regenerations: [...regenerations.filter((r) => !replacedIds.has(r.id)), record].sort(
      (a, b) => a.start - b.start
    ),
  };
}

/** Put the recording back: drop the regeneration and restore its original words. */
export function revertRegeneration(
  words: Word[],
  regenerations: Regeneration[],
  regenId: string
): { words: Word[]; regenerations: Regeneration[] } | null {
  const regen = regenerations.find((r) => r.id === regenId);
  if (!regen) return null;
  // Its words, plus any typed over them with Correct (those lose regenId).
  const kept = words.filter(
    (w) =>
      w.regenId !== regenId &&
      !(w.start >= regen.start - EPS && w.end <= regen.end + EPS && !w.deleted)
  );
  // The original words go back where the regenerated ones were.
  let at = kept.findIndex((w) => w.start >= regen.start - EPS);
  if (at < 0) at = kept.length;
  return {
    words: [...kept.slice(0, at), ...regen.originalWords, ...kept.slice(at)],
    regenerations: regenerations.filter((r) => r.id !== regenId),
  };
}

/** The regeneration playing at original-media time `t`, if any. */
export function regenerationAt(t: number, regenerations: Regeneration[]): Regeneration | null {
  for (const r of regenerations) {
    if (t < r.start - EPS) return null;
    if (t < r.end - EPS) return r;
  }
  return null;
}

// ── Export ───────────────────────────────────────────────────────────────────

/** A kept range, optionally voiced from the regenerated track. */
export interface VoicedRange {
  start: number;
  end: number;
  speed?: number;
  /** Set when this piece's audio comes from the voice track. */
  voice?: { offset: number; stretch: number };
}

/**
 * Split kept ranges at regeneration edges. Pieces inside a regeneration take
 * their audio from the voice track at `offset` (seconds into the track),
 * played `stretch`× to fit.
 */
export function splitRangesByRegenerations<R extends { start: number; end: number }>(
  ranges: R[],
  regenerations: Regeneration[],
  trackOffsets: Map<string, number>
): Array<R & VoicedRange> {
  if (regenerations.length === 0) return ranges.map((r) => ({ ...r }));
  const out: Array<R & VoicedRange> = [];
  for (const range of ranges) {
    const edges = regenerations
      .flatMap((r) => [r.start, r.end])
      .filter((t) => t > range.start + EPS && t < range.end - EPS)
      .sort((a, b) => a - b);
    let cursor = range.start;
    for (const t of [...edges, range.end]) {
      if (t - cursor > EPS) {
        const regen = regenerationAt((cursor + t) / 2, regenerations);
        const base = regen ? trackOffsets.get(regen.id) : undefined;
        out.push(
          regen && base !== undefined
            ? {
                ...range,
                start: cursor,
                end: t,
                voice: {
                  offset: base + (cursor - regen.start) * regen.stretch,
                  stretch: regen.stretch,
                },
              }
            : { ...range, start: cursor, end: t }
        );
      }
      cursor = t;
    }
  }
  return out;
}

// ── WAV helpers ──────────────────────────────────────────────────────────────

export interface Pcm16 {
  sampleRate: number;
  samples: Int16Array;
}

/** Parse a mono/stereo PCM16 WAV (first channel kept). Null if not PCM16. */
export function parsePcm16Wav(bytes: Uint8Array): Pcm16 | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) =>
    String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      if (format !== 1 || bits !== 16 || channels < 1 || sampleRate <= 0) return null;
      const end = Math.min(bytes.byteLength, body + size);
      const frames = Math.floor((end - body) / (2 * channels));
      const samples = new Int16Array(frames);
      for (let i = 0; i < frames; i++) samples[i] = view.getInt16(body + i * 2 * channels, true);
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

export function encodePcm16Wav({ sampleRate, samples }: Pcm16): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const put = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i);
  };
  put(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) view.setInt16(44 + i * 2, samples[i], true);
  return out;
}

/** Pad (or trim) to exactly `seconds`, with a short fade at a trimmed end. */
export function fitPcmLength(pcm: Pcm16, seconds: number): Pcm16 {
  const n = Math.max(1, Math.round(seconds * pcm.sampleRate));
  const out = new Int16Array(n);
  out.set(pcm.samples.subarray(0, Math.min(n, pcm.samples.length)));
  if (pcm.samples.length > n) {
    const fade = Math.min(n, Math.round(pcm.sampleRate * 0.01));
    for (let i = 0; i < fade; i++) out[n - 1 - i] = Math.round(out[n - 1 - i] * (i / fade));
  }
  return { sampleRate: pcm.sampleRate, samples: out };
}

/**
 * One WAV holding every regeneration back to back, for export: ffmpeg reads
 * it as a second input. Returns the track and each regeneration's offset.
 */
export function buildVoiceTrack(
  items: Array<{ id: string; pcm: Pcm16 }>
): { wav: Uint8Array; offsets: Map<string, number> } | null {
  if (items.length === 0) return null;
  const rate = items[0].pcm.sampleRate;
  if (items.some((i) => i.pcm.sampleRate !== rate)) return null;
  const total = items.reduce((a, i) => a + i.pcm.samples.length, 0);
  const samples = new Int16Array(total);
  const offsets = new Map<string, number>();
  let at = 0;
  for (const item of items) {
    offsets.set(item.id, at / rate);
    samples.set(item.pcm.samples, at);
    at += item.pcm.samples.length;
  }
  return { wav: encodePcm16Wav({ sampleRate: rate, samples }), offsets };
}

// ── Loading saved projects ───────────────────────────────────────────────────

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** Keep only well-formed saved regenerations (a damaged one is dropped, not trusted). */
export function sanitizeRegenerations(value: unknown): Regeneration[] {
  if (!Array.isArray(value)) return [];
  const out: Regeneration[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Partial<Regeneration>;
    if (
      typeof r.id !== "string" ||
      !finite(r.start) ||
      !finite(r.end) ||
      r.start < 0 ||
      r.end <= r.start ||
      !finite(r.stretch) ||
      r.stretch < 1 ||
      r.stretch > MAX_STRETCH + 0.01 ||
      typeof r.text !== "string" ||
      !finite(r.speaker) ||
      !isVoiceLanguage(r.voiceLanguage) ||
      typeof Blob === "undefined" ||
      !(r.audio instanceof Blob) ||
      !Array.isArray(r.originalWords)
    ) {
      continue;
    }
    out.push({
      id: r.id,
      start: r.start,
      end: r.end,
      text: r.text,
      speaker: r.speaker,
      voiceLanguage: r.voiceLanguage,
      engine: typeof r.engine === "string" ? r.engine : "unknown",
      audio: r.audio,
      stretch: r.stretch,
      originalWords: r.originalWords as Word[],
      createdAt: finite(r.createdAt) ? r.createdAt : 0,
    });
  }
  out.sort((a, b) => a.start - b.start);
  // Overlaps can't come from the editor; drop later ones if a save has them.
  return out.filter((r, i) => i === 0 || r.start >= out[i - 1].end - EPS);
}

/**
 * Export input for kept `ranges`: the ranges split and tagged where a
 * regeneration voices them, and the voice track to pass as ffmpeg input 1
 * (null when nothing kept is regenerated).
 */
export async function prepareVoiceExport<R extends { start: number; end: number }>(
  ranges: R[],
  regenerations: Regeneration[]
): Promise<{ ranges: Array<R & VoicedRange>; voiceTrack: Uint8Array | null }> {
  const used = regenerations.filter((r) =>
    ranges.some((k) => k.start < r.end - EPS && k.end > r.start + EPS)
  );
  if (used.length === 0) return { ranges: ranges.map((r) => ({ ...r })), voiceTrack: null };
  const items: Array<{ id: string; pcm: Pcm16 }> = [];
  for (const r of used) {
    const pcm = parsePcm16Wav(new Uint8Array(await r.audio.arrayBuffer()));
    if (!pcm)
      throw new Error("A regenerated line's audio is damaged. Restore it and generate it again.");
    // Exactly the slot's length at its stretch, whatever rounding the file had.
    items.push({ id: r.id, pcm: fitPcmLength(pcm, (r.end - r.start) * r.stretch) });
  }
  const rate = items[0].pcm.sampleRate;
  if (items.some((i) => i.pcm.sampleRate !== rate)) {
    throw new Error("Regenerated lines have mixed sample rates. Generate them again.");
  }
  const track = buildVoiceTrack(items)!;
  return {
    ranges: splitRangesByRegenerations(ranges, used, track.offsets),
    voiceTrack: track.wav,
  };
}
