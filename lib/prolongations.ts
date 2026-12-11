/**
 * Pass 5 — Prolongation & Intra-Word / Overlong Speech Detection.
 *
 * Adapted conservatively from dougcalobrisi/erm (MIT License) acoustic-envelope
 * techniques and linguistic prolongation analysis (`अच्छ्छ्छा`, `रुकोओओ`, `sooooo`).
 *
 * Strictly produces reviewable ("possible") candidates — never auto-cuts.
 * Legitimate Hindi/English vocabulary is protected by conservative duration
 * bounds and sum-of-runs guards.
 */

import { PROTECTED_HINDI_WORDS, normalizeFillerToken } from "./lexicon";
import type { Word } from "./types";

export interface ProlongationCandidate {
  key: string;
  wordId: number;
  text: string;
  start: number;
  end: number;
  kind: "textual-prolongation" | "intra-word-hesitation" | "overlong-word";
  reason: string;
}

// Triple+ repeated Devanagari consonant, independent vowel, or dependent matra / nasal mark
const DEVANAGARI_PROLONGATION_RE =
  /([अ-ह])\1{2,}|([\u093E-\u094C\u0902\u0901])\2{2,}|(\u094D[\u0915-\u0939])\3{2,}/u;
// Triple+ repeated Latin vowel/sonorant inside a non-abbreviation word
const LATIN_PROLONGATION_RE = /([aeiouy])\1{2,}/iu;

/**
 * Check whether a word token shows explicit orthographic prolongation (e.g.
 * `अच्छ्छ्छा`, `रुकोओओ`, `नाआआ`, `उंंं`, `sooooo`, `pleeease`).
 * Excludes protected valid Hindi forms.
 */
export function isTextualProlongation(rawText: string): boolean {
  const norm = normalizeFillerToken(rawText);
  if (!norm || PROTECTED_HINDI_WORDS.has(norm)) return false;
  return (
    DEVANAGARI_PROLONGATION_RE.test(norm) ||
    LATIN_PROLONGATION_RE.test(norm)
  );
}

/**
 * Count approximate visual / orthographic units (skipping combining marks) so
 * multi-matra Devanagari words are not underestimated compared to Latin text.
 */
function visualUnitCount(text: string): number {
  const norm = normalizeFillerToken(text);
  if (!norm) return 0;
  let units = 0;
  for (const ch of norm) {
    // Skip Devanagari dependent vowel signs, virama, anusvara, candrabindu, nukta
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x093c && code <= 0x094d) ||
      (code >= 0x0901 && code <= 0x0903)
    ) {
      continue;
    }
    units++;
  }
  return Math.max(1, units);
}

/** Conservative upper bound for expected spoken duration of a word (seconds). */
export function expectedMaxWordDuration(text: string): number {
  const units = visualUnitCount(text);
  if (units === 0) return 0.45;
  return 0.22 + 0.14 * units;
}

/**
 * Lightweight 10ms RMS-envelope intra-word and overlong-word detector adapted
 * from `erm` (`detect_intraword_fillers` / `detect_overlong_words`).
 * Returns review-only `ProlongationCandidate[]` without retaining PCM audio.
 */
export function detectAcousticProlongations(
  audio: Float32Array,
  sampleRate: number,
  words: Word[]
): ProlongationCandidate[] {
  if (audio.length === 0 || sampleRate <= 0 || words.length === 0) return [];

  const winSamples = Math.max(1, Math.round((10 * sampleRate) / 1000)); // 10ms hop
  const frameCount = Math.floor(audio.length / winSamples);
  if (frameCount === 0) return [];

  const envelope = new Float32Array(frameCount);
  let peak = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * winSamples;
    let sumSq = 0;
    for (let i = start; i < start + winSamples; i++) {
      const s = audio[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / winSamples);
    envelope[f] = rms;
    if (rms > peak) peak = rms;
  }
  if (peak <= 0) return [];

  const threshold = peak * 0.01; // -40 dB relative to recording peak
  const minDipFrames = 5; // 50ms silence dip
  const frameS = winSamples / sampleRate;

  const candidates: ProlongationCandidate[] = [];

  for (const w of words) {
    if (w.deleted) continue;
    const actual = w.end - w.start;
    if (actual < 0.85) continue;
    const expected = expectedMaxWordDuration(w.text);
    if (actual <= expected * 2.0) continue;

    const f0 = Math.max(0, Math.floor(w.start / frameS));
    const f1 = Math.min(frameCount, Math.ceil(w.end / frameS));
    if (f1 - f0 < minDipFrames * 2) continue;

    // Extract voiced runs separated by >= 50ms dips
    const runs: Array<[number, number]> = [];
    let i = f0;
    while (i < f1 && envelope[i] <= threshold) i++;
    while (i < f1) {
      const runStart = i;
      let pushed = false;
      while (i < f1) {
        if (envelope[i] > threshold) {
          i++;
          continue;
        }
        let j = i;
        while (j < f1 && envelope[j] <= threshold) j++;
        if (j - i >= minDipFrames) {
          runs.push([runStart, i]);
          pushed = true;
          i = j;
          break;
        }
        i = j;
      }
      if (!pushed) {
        runs.push([runStart, f1]);
      }
    }

    if (runs.length >= 2) {
      const voicedTotal = runs.reduce((acc, [a, b]) => acc + (b - a) * frameS, 0);
      if (voicedTotal > expected * 1.4) {
        const tailRun = runs[runs.length - 1];
        const tailStart = Number((tailRun[0] * frameS).toFixed(3));
        const tailEnd = Number((tailRun[1] * frameS).toFixed(3));
        if (tailEnd - tailStart >= 0.14) {
          candidates.push({
            key: `prolong-intra-${w.id}-${tailStart.toFixed(3)}`,
            wordId: w.id,
            text: w.text,
            start: tailStart,
            end: tailEnd,
            kind: "intra-word-hesitation",
            reason: `Word span (${actual.toFixed(2)}s) contains separate voiced tail — possible fused hesitation.`,
          });
          continue;
        }
      }
    }

    if (actual >= Math.max(1.2, expected * 2.5)) {
      candidates.push({
        key: `prolong-long-${w.id}-${w.start.toFixed(3)}`,
        wordId: w.id,
        text: w.text,
        start: w.start,
        end: w.end,
        kind: "overlong-word",
        reason: `Unusually long word duration (${actual.toFixed(2)}s vs ~${expected.toFixed(2)}s expected) — possible prolonged vowel.`,
      });
    }
  }

  return candidates;
}
