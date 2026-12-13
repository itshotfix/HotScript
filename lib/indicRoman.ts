/**
 * Brahmic -> Roman (<Lang>ish) transliteration for Indian languages.
 *
 * Uses `brahmicToDevanagari` from `lib/indicScripts.ts` so one phonetic
 * Devanagari -> Latin mapper handles all nine Brahmic scripts (Telugu, Tamil,
 * Kannada, Malayalam, Bengali, Gurmukhi, Gujarati, Odia, Devanagari).
 */

import {
  BRAHMIC_INDIC_RE,
  brahmicToDevanagari,
  detectIndicScript,
  type IndicScript,
} from "./indicScripts";

const VIRAMA = "\u094D";
const NUKTA = "\u093C";

const INDEPENDENT_VOWELS: Readonly<Record<string, string>> = {
  "\u0905": "a", // अ
  "\u0906": "aa", // आ
  "\u0907": "i", // इ
  "\u0908": "ee", // ई
  "\u0909": "u", // उ
  "\u090A": "oo", // ऊ
  "\u090B": "ri", // ऋ
  "\u090E": "e", // ऎ (short e, Dravidian)
  "\u090F": "e", // ए
  "\u0910": "ai", // ऐ
  "\u0912": "o", // ऒ (short o, Dravidian)
  "\u0913": "o", // ओ
  "\u0914": "au", // औ
};

const MATRAS: Readonly<Record<string, string>> = {
  "\u093E": "aa", // ा
  "\u093F": "i", // ि
  "\u0940": "ee", // ी
  "\u0941": "u", // ु
  "\u0942": "oo", // ू
  "\u0943": "ri", // ृ
  "\u0946": "e", // ॆ (short e)
  "\u0947": "e", // े
  "\u0948": "ai", // ै
  "\u094A": "o", // ॊ (short o)
  "\u094B": "o", // ो
  "\u094C": "au", // ौ
};

const CONSONANTS: Readonly<Record<string, string>> = {
  "\u0915": "k", // क
  "\u0916": "kh", // ख
  "\u0917": "g", // ग
  "\u0918": "gh", // घ
  "\u0919": "ng", // ङ
  "\u091A": "ch", // च
  "\u091B": "chh", // छ
  "\u091C": "j", // ज
  "\u091D": "jh", // झ
  "\u091E": "ny", // ञ
  "\u091F": "t", // ट
  "\u0920": "th", // ठ
  "\u0921": "d", // ड
  "\u0922": "dh", // ढ
  "\u0923": "n", // ण
  "\u0924": "t", // त
  "\u0925": "th", // थ
  "\u0926": "d", // द
  "\u0927": "dh", // ध
  "\u0928": "n", // न
  "\u0929": "n", // ऩ (Tamil alveolar n)
  "\u092A": "p", // प
  "\u092B": "ph", // फ
  "\u092C": "b", // ब
  "\u092D": "bh", // भ
  "\u092E": "m", // म
  "\u092F": "y", // य
  "\u0930": "r", // र
  "\u0931": "r", // ऱ (Dravidian trill)
  "\u0932": "l", // ल
  "\u0933": "l", // ळ
  "\u0934": "zh", // ऴ (Tamil/Malayalam zha)
  "\u0935": "v", // व
  "\u0936": "sh", // श
  "\u0937": "sh", // ष
  "\u0938": "s", // स
  "\u0939": "h", // ह
};

const NUKTA_CONSONANTS: Readonly<Record<string, string>> = {
  "\u0915": "q", // क़
  "\u0916": "kh", // ख़
  "\u0917": "gh", // ग़
  "\u091C": "z", // ज़
  "\u0921": "r", // ड़
  "\u0922": "rh", // ढ़
  "\u092B": "f", // फ़
  "\u092F": "y", // य़
};

const DRAVIDIAN_SCRIPTS = new Set<IndicScript>([
  "Telugu",
  "Tamil",
  "Kannada",
  "Malayalam",
]);

function isNasalLabial(nextConsonant: string | undefined): boolean {
  return (
    nextConsonant === "\u092A" ||
    nextConsonant === "\u092B" ||
    nextConsonant === "\u092C" ||
    nextConsonant === "\u092D" ||
    nextConsonant === "\u092E"
  );
}

/**
 * Transliterate a single Brahmic Indian-script token into readable Roman
 * (`<Lang>ish`). Non-Brahmic characters (digits, ASCII, punctuation) pass through.
 */
export function transliterateBrahmicToRoman(
  token: string,
  hintScript?: IndicScript | null
): string {
  if (!token || !BRAHMIC_INDIC_RE.test(token)) return token;

  const detected = hintScript ?? detectIndicScript(token);
  const dropFinalSchwa = !detected || !DRAVIDIAN_SCRIPTS.has(detected);
  const deva = brahmicToDevanagari(token);
  const chars = Array.from(deva);

  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];

    if (INDEPENDENT_VOWELS[ch]) {
      out += INDEPENDENT_VOWELS[ch];
      continue;
    }

    if (CONSONANTS[ch]) {
      let base = CONSONANTS[ch];
      if (chars[i + 1] === NUKTA) {
        base = NUKTA_CONSONANTS[ch] ?? base;
        i++;
      }
      out += base;

      const next = chars[i + 1];
      if (next === VIRAMA) {
        // Explicit virama suppresses inherent 'a'.
        i++;
      } else if (next && MATRAS[next]) {
        out += MATRAS[next];
        i++;
      } else {
        // Inherent 'a': drop on word-final consonant in Indo-Aryan scripts.
        const isWordFinal = i === chars.length - 1;
        if (!(dropFinalSchwa && isWordFinal)) {
          out += "a";
        }
      }
      continue;
    }

    // Nasalization & visarga
    if (ch === "\u0902" || ch === "\u0901") {
      // Anusvara / Chandrabindu: 'm' before labials, 'n' otherwise.
      out += isNasalLabial(chars[i + 1]) ? "m" : "n";
      continue;
    }
    if (ch === "\u0903") {
      out += "h";
      continue;
    }

    // Pass through non-Brahmic characters (digits, hyphens, etc.)
    if (!BRAHMIC_INDIC_RE.test(ch)) {
      out += ch;
    }
  }

  return out || token;
}
