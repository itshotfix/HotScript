/**
 * Indian script registry and comparison-only folding.
 *
 * Every helper here is for MATCHING ONLY (duplicate takes, fillers): nothing
 * in this file may be used to rewrite `Word.text`.
 *
 * The nine Brahmic scripts below share the ISCII-derived Unicode layout: the
 * same letter sits at the same offset inside each 128-codepoint block. That
 * lets one table fold Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu,
 * Kannada and Malayalam onto Devanagari, so they reuse the existing
 * Devanagari → phonetic pipeline in scriptEquivalence.ts. Offsets whose
 * meaning differs per script (0x58–0x5F and script-specific extras) are
 * handled explicitly instead of by offset.
 */

export type IndicScript =
  | "Devanagari"
  | "Bengali"
  | "Gurmukhi"
  | "Gujarati"
  | "Odia"
  | "Tamil"
  | "Telugu"
  | "Kannada"
  | "Malayalam";

/** First codepoint of each Brahmic block (Devanagari = 0x0900). */
export const INDIC_SCRIPT_BLOCKS: Readonly<Record<IndicScript, number>> = {
  Devanagari: 0x0900,
  Bengali: 0x0980,
  Gurmukhi: 0x0a00,
  Gujarati: 0x0a80,
  Odia: 0x0b00,
  Tamil: 0x0b80,
  Telugu: 0x0c00,
  Kannada: 0x0c80,
  Malayalam: 0x0d00,
};

const BLOCK_TO_SCRIPT = new Map<number, IndicScript>(
  (Object.entries(INDIC_SCRIPT_BLOCKS) as Array<[IndicScript, number]>).map(([script, base]) => [
    base,
    script,
  ])
);

/** Any letter from a non-Devanagari Brahmic block (Bengali … Malayalam). */
export const NON_DEVANAGARI_INDIC_RE = /[ঀ-ൿ]/;
/** Any letter from any of the nine Brahmic blocks. */
export const BRAHMIC_INDIC_RE = /[ऀ-ൿ]/;

/** Script of the first Brahmic letter in `text`, or null when there is none. */
export function detectIndicScript(text: string): IndicScript | null {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x0900 || cp > 0x0d7f) continue;
    const base = cp - (cp % 0x80);
    const script = BLOCK_TO_SCRIPT.get(base);
    if (script) return script;
  }
  return null;
}

const ZW_RE = /[​-‍⁠﻿]/g;

/**
 * Comparison-only Unicode fold applied before any script mapping:
 * NFC, zero-width joiners removed, and spellings Unicode does not treat as
 * canonically equal but readers do (Malayalam chillus written as letter +
 * virama + ZWJ vs the atomic chillu; the lone Malayalam AU length mark).
 */
export function foldIndicUnicode(text: string): string {
  let s = text.normalize("NFC");
  // Malayalam: consonant + virama + ZWJ is the pre-Unicode-5.1 chillu
  // spelling. Map both spellings to consonant + virama.
  s = s
    .replace(/ൺ/g, "ണ്") // ൺ  ṇ
    .replace(/ൻ/g, "ന്") // ൻ  n
    .replace(/ർ/g, "ര്") // ർ  r
    .replace(/ൽ/g, "ല്") // ൽ  l
    .replace(/ൾ/g, "ള്") // ൾ  ḷ
    .replace(/ൿ/g, "ക്") // ൿ  k
    .replace(/ൌ/g, "ൗ"); // ൌ (old AU sign) → ൗ (AU length mark)
  // Bengali khanda ta is a dead ta.
  s = s.replace(/ৎ/g, "ত্");
  s = s.replace(ZW_RE, "");
  return s;
}

/**
 * Per-script codepoints whose offset does NOT line up with Devanagari, mapped
 * to a Devanagari string (empty string = drop for comparison).
 */
const SPECIAL_TO_DEVANAGARI: Readonly<Record<number, string>> = {
  // Bengali / Assamese
  0x09dc: "ड़", // ড় → ड़
  0x09dd: "ढ़", // ঢ় → ढ़
  0x09df: "य", // য় → य
  0x09f0: "र", // Assamese ৰ (ra) → र
  0x09f1: "व", // Assamese ৱ (wa) → व
  0x09d7: "", // Bengali AU length mark (only seen un-composed)
  // Gurmukhi
  0x0a59: "ख़", // ਖ਼
  0x0a5a: "ग़", // ਗ਼
  0x0a5b: "ज़", // ਜ਼
  0x0a5c: "ड़", // ੜ → ड़
  0x0a5e: "फ़", // ਫ਼
  0x0a70: "ं", // tippi → anusvara
  0x0a71: "", // addak (gemination): comparison collapses doubles anyway
  0x0a72: "इ", // iri → इ carrier (approx.)
  0x0a73: "उ", // ura → उ carrier (approx.)
  0x0a75: "", // yakash
  // Odia
  0x0b5c: "ड़", // ଡ଼
  0x0b5d: "ढ़", // ଢ଼
  0x0b5f: "य", // ୟ → य
  0x0b71: "व", // ୱ → व
  0x0b56: "", // AI length mark
  0x0b57: "", // AU length mark
  // Tamil
  0x0bd7: "", // AU length mark
  // Telugu
  0x0c55: "",
  0x0c56: "",
  0x0c58: "त्स", // ౘ (tsa) approx.
  0x0c59: "ज़", // ౙ (dza) approx.
  0x0c5a: "ऱ", // ౚ (rra)
  // Kannada
  0x0cd5: "",
  0x0cd6: "",
  0x0cde: "ळ", // ೞ (llla) → ळ
  // Malayalam
  0x0d57: "ौ", // AU length mark → ौ
};

/**
 * Fold any of the eight non-Devanagari Brahmic scripts onto Devanagari by
 * block offset (comparison only). Devanagari, Latin, digits and other scripts
 * pass through unchanged; native digits become ASCII digits.
 */
export function brahmicToDevanagari(text: string): string {
  const folded = foldIndicUnicode(text);
  if (!NON_DEVANAGARI_INDIC_RE.test(folded)) return folded;
  let out = "";
  for (const ch of folded) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x0980 || cp > 0x0d7f) {
      out += ch;
      continue;
    }
    const special = SPECIAL_TO_DEVANAGARI[cp];
    if (special !== undefined) {
      out += special;
      continue;
    }
    const offset = cp % 0x80;
    if (offset >= 0x66 && offset <= 0x6f) {
      out += String.fromCharCode(0x30 + offset - 0x66);
      continue;
    }
    // 0x58–0x5F differ per script; anything not mapped above is dropped
    // rather than guessed. Above 0x70 are script-specific signs.
    if ((offset >= 0x58 && offset <= 0x5f) || offset >= 0x70) continue;
    out += String.fromCharCode(0x0900 + offset);
  }
  return out.normalize("NFC");
}
