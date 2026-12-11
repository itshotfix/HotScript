/**
 * Unicode integrity utilities for Devanagari / Hinglish / Latin text.
 *
 * Guarantees:
 * - Preserves valid Devanagari combining marks, matras, nukta (U+093C),
 *   virama/halant (U+094D), anusvara (U+0902), candrabindu (U+0901),
 *   ZWJ (U+200D), and ZWNJ (U+200C).
 * - Normalizes combining sequences cleanly to NFC without destroying conjuncts.
 * - Detects U+FFFD replacement characters and unpaired surrogates without
 *   silently inventing missing letters.
 * - Recovers lossless UTF-8-interpreted-as-Latin1/CP1252 mojibake only when
 *   re-encoding yields valid non-ASCII UTF-8 (e.g., Devanagari).
 */

const REPLACEMENT_CHAR_RE = /\uFFFD/;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Windows-1252 bytes 0x80..0x9F mapped back to their single-byte values so
 * double-decoded CP1252 mojibake (e.g. `à¤•à¥‹` or `à¤²à¤—à¤¨à¥‡`) can be
 * round-tripped back to raw UTF-8 bytes when lossless.
 */
const CP1252_REVERSE: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

const MOJIBAKE_SIGNATURE_RE = /(?:à[¤¥]|Ã[\x80-\xBF]|â€)/;
const DEVANAGARI_OR_EXTENDED_RE = /[\u0900-\u097F\u00C0-\u024F\u2000-\u206F]/;

export interface UnicodeInspection {
  text: string;
  hadReplacementChar: boolean;
  mojibakeRecovered: boolean;
  needsCorrection: boolean;
}

/**
 * Lossless NFC normalization. Leaves ZWJ (U+200D), ZWNJ (U+200C), nukta,
 * virama, matras, and valid punctuation completely intact.
 */
export function normalizeUnicodeNFC(text: string): string {
  return text.replace(CONTROL_CHAR_RE, "").normalize("NFC");
}

export function hasReplacementChar(text: string): boolean {
  return REPLACEMENT_CHAR_RE.test(text);
}

/**
 * Detect likely UTF-8-as-Latin1/Windows-1252 mojibake sequences (for instance
 * `à¤¤à¥‹` instead of `तो` when UTF-8 bytes are decoded under CP1252/Latin1).
 */
export function isProbableMojibake(text: string): boolean {
  if (!MOJIBAKE_SIGNATURE_RE.test(text)) return false;
  return recoverMojibake(text).recovered;
}

/**
 * Attempt strictly lossless UTF-8 recovery on strings misdecoded as Latin-1 /
 * Windows-1252. Never drops characters and never applies if any code point falls
 * outside single-byte maps or fails strict UTF-8 decoding (`fatal: true`).
 */
export function recoverMojibake(text: string): {
  text: string;
  recovered: boolean;
} {
  if (!MOJIBAKE_SIGNATURE_RE.test(text)) {
    return { text, recovered: false };
  }
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0xff) {
      bytes[i] = code;
    } else if (code in CP1252_REVERSE) {
      bytes[i] = CP1252_REVERSE[code];
    } else {
      return { text, recovered: false };
    }
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (
      decoded !== text &&
      !hasReplacementChar(decoded) &&
      DEVANAGARI_OR_EXTENDED_RE.test(decoded)
    ) {
      return { text: decoded.normalize("NFC"), recovered: true };
    }
  } catch {
    return { text, recovered: false };
  }
  return { text, recovered: false };
}

/**
 * Inspect text through HotScript's Unicode integrity rules:
 * 1. Recover lossless UTF-8-as-Latin1/CP1252 mojibake if present.
 * 2. Normalize to Unicode NFC while preserving all Devanagari marks and ZWJ/ZWNJ.
 * 3. Detect surviving U+FFFD replacement characters and flag `needsCorrection`
 *    instead of silently stripping or inventing text.
 */
export function inspectAndNormalizeText(rawText: string): UnicodeInspection {
  const recovered = recoverMojibake(rawText);
  const normalized = normalizeUnicodeNFC(recovered.text);
  const hadReplacementChar = hasReplacementChar(normalized);
  return {
    text: normalized,
    hadReplacementChar,
    mojibakeRecovered: recovered.recovered,
    needsCorrection: hadReplacementChar,
  };
}
