/**
 * Multilingual & Hinglish cross-script comparison normalization.
 *
 * Strictly comparison-only: never alters original `Word.text`, preserves
 * Devanagari matras, nukta, virama, ZWJ, and ZWNJ intact in the transcript,
 * and bridges Devanagari ↔ Romanized Hindi phonetically without translation.
 */

import { resolveAsrLanguageMode, type TranscriptLanguage } from "./languages";
import { normalizeUnicodeNFC } from "./unicode";
import { convertUrduTokenToDevanagari, hasUrduScript } from "./urduToDevanagari";
import { brahmicToDevanagari, NON_DEVANAGARI_INDIC_RE } from "./indicScripts";

const DEVANAGARI_RE = /[\u0900-\u097F]/;

/** Common English contractions & colloquial ASR variants mapped to canonical multi-word forms. */
const ENGLISH_EXPANSIONS: Record<string, readonly string[]> = {
  "i'm": ["i", "am"],
  "i’m": ["i", "am"],
  im: ["i", "am"],
  "you're": ["you", "are"],
  "you’re": ["you", "are"],
  "we're": ["we", "are"],
  "we’re": ["we", "are"],
  "they're": ["they", "are"],
  "they’re": ["they", "are"],
  "it's": ["it", "is"],
  "it’s": ["it", "is"],
  "that's": ["that", "is"],
  "that’s": ["that", "is"],
  "there's": ["there", "is"],
  "there’s": ["there", "is"],
  "what's": ["what", "is"],
  "what’s": ["what", "is"],
  "let's": ["let", "us"],
  "let’s": ["let", "us"],
  "don't": ["do", "not"],
  "don’t": ["do", "not"],
  "didn't": ["did", "not"],
  "didn’t": ["did", "not"],
  "can't": ["can", "not"],
  "can’t": ["can", "not"],
  "won't": ["will", "not"],
  "won’t": ["will", "not"],
  "i'll": ["i", "will"],
  "i’ll": ["i", "will"],
  "i've": ["i", "have"],
  "i’ve": ["i", "have"],
  gonna: ["going", "to"],
  wanna: ["want", "to"],
  gotta: ["got", "to"],
  kinda: ["kind", "of"],
  sorta: ["sort", "of"],
};

/**
 * Raw spellings of high-frequency function words / pronouns / auxiliaries that
 * should never count as "unique content". Compared against canonical tokens, so
 * the exported sets below run every entry through `canonicalizePhoneticToken`
 * (otherwise "bhi", "with", "was", "woh"… never match: the transcript side
 * becomes "bi", "vith", "vas", "voh").
 */
const RAW_ENGLISH_STOPWORDS: readonly string[] = [
  // English function words
  "a",
  "an",
  "the",
  "i",
  "am",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "for",
  "with",
  "from",
  "and",
  "or",
  "but",
  "so",
  "that",
  "this",
  "it",
  "we",
  "you",
  "they",
  "he",
  "she",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "will",
  "would",
  "can",
  "could",
  "my",
  "your",
  "our",
  "their",
  "his",
  "her",
  "as",
  "if",
  "not",
  "just",
  "now",
  "today",
];

const RAW_HINDI_STOPWORDS: readonly string[] = [
  // Hindi / Hinglish function words (phonetic form)
  "me",
  "men",
  "main",
  "hum",
  "ham",
  "aap",
  "ap",
  "tu",
  "tum",
  "ye",
  "yah",
  "wo",
  "woh",
  "wah",
  "vo",
  "ek",
  "ko",
  "ka",
  "ki",
  "ke",
  "se",
  "ne",
  "par",
  "pe",
  "aur",
  "or",
  "ya",
  "bhi",
  "to",
  "toh",
  "hi",
  "he",
  "hai",
  "hain",
  "ho",
  "hun",
  "hoon",
  "tha",
  "the",
  "thi",
  "kar",
  "kiya",
  "kya",
  "nahi",
  "nahin",
  "aj",
  "aaj",
  "ab",
  "is",
  "us",
  "in",
  "un",
  // Determiners, relatives and light-verb forms: swapping one of these
  // ("कुछ" ↔ "कोई", "करो" ↔ "कर दू") is a rewording, not new content.
  "kuch",
  "koi",
  "jo",
  "jab",
  "tab",
  "jaise",
  "karo",
  "karen",
  "karna",
  "karne",
  "karte",
  "karta",
  "karti",
  "raha",
  "rahe",
  "rahi",
  "de",
  "du",
  "dun",
  "diya",
  "dena",
  "gaya",
  "gayi",
  "hoga",
  "hogi",
  "sakte",
  "sakta",
  "sakti",
];

const RAW_STOPWORDS: readonly string[] = [...RAW_ENGLISH_STOPWORDS, ...RAW_HINDI_STOPWORDS];

/** Raw spellings of words that signal an incomplete / cut-off phrase at the end. */
const RAW_ENGLISH_INCOMPLETE_TRAILING: readonly string[] = [
  "a",
  "an",
  "the",
  "to",
  "of",
  "in",
  "on",
  "at",
  "by",
  "for",
  "with",
  "from",
  "and",
  "or",
  "but",
  "how",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "that",
  "this",
  "i",
  "we",
  "you",
  "they",
  "is",
  "are",
  "was",
  "were",
  "am",
  "will",
  "would",
  "can",
  "could",
  "going",
  "want",
  "wanted",
  "trying",
];

const RAW_INCOMPLETE_TRAILING_WORDS: readonly string[] = [
  ...RAW_ENGLISH_INCOMPLETE_TRAILING,
  // Phonetic Hindi / Hinglish postpositions & conjunctions
  "ka",
  "ki",
  "ke",
  "ko",
  "se",
  "men",
  "me",
  "par",
  "pe",
  "aur",
  "ya",
  "agar",
  "to",
  "kyunki",
  "kynki",
  "kyonki",
  "isliye",
  "ek",
  "mera",
  "meri",
  "mere",
  "apna",
  "apni",
  "apne",
  "hamara",
  "kuch",
  "bahut",
  "karne",
  "bnane",
  "banane",
];

// Devanagari → Roman phonetic tables
const DEVA_VOWELS: Record<string, string> = {
  अ: "a",
  आ: "aa",
  इ: "i",
  ई: "i",
  उ: "u",
  ऊ: "u",
  ऋ: "ri",
  ए: "e",
  ऐ: "ai",
  ओ: "o",
  औ: "au",
  ऑ: "o",
  ऍ: "e",
  // Short e / o, reached by folding Dravidian scripts onto Devanagari.
  ऎ: "e",
  ऒ: "o",
  ऌ: "li",
};

const DEVA_MATRAS: Record<string, string> = {
  "ा": "aa",
  "ि": "i",
  "ी": "i",
  "ु": "u",
  "ू": "u",
  "ृ": "ri",
  "े": "e",
  "ै": "ai",
  "ो": "o",
  "ौ": "au",
  "ॉ": "o",
  "ॅ": "e",
  "ॆ": "e",
  "ॊ": "o",
  "ॢ": "li",
};

const DEVA_CONSONANTS: Record<string, string> = {
  क: "k",
  ख: "kh",
  ग: "g",
  घ: "gh",
  ङ: "ng",
  च: "ch",
  छ: "chh",
  ज: "j",
  झ: "jh",
  ञ: "ny",
  ट: "t",
  ठ: "th",
  ड: "d",
  ढ: "dh",
  ण: "n",
  त: "t",
  थ: "th",
  द: "d",
  ध: "dh",
  न: "n",
  प: "p",
  फ: "ph",
  ब: "b",
  भ: "bh",
  म: "m",
  य: "y",
  र: "r",
  ल: "l",
  व: "v",
  श: "sh",
  ष: "sh",
  स: "s",
  ह: "h",
  // Precomposed nukta forms
  क़: "q",
  ख़: "kh",
  ग़: "gh",
  ज़: "z",
  ड़: "r",
  ढ़: "rh",
  फ़: "f",
  य़: "y",
  // Dravidian / Marathi letters (Tamil ன ற ழ, Marathi and Dravidian ळ).
  ऩ: "n",
  ऱ: "r",
  ळ: "l",
  ऴ: "l",
};

const HALANT = "\u094D";
const NUKTA = "\u093C";
const ANUSVARA_CANDRA = new Set(["\u0902", "\u0901"]);
const VISARGA = "\u0903";

/**
 * Algorithmic Devanagari → phonetic Roman transliteration.
 * Preserves Hindi/Marathi lexical structure without any translation.
 */
export function transliterateDevanagariToPhonetic(input: string): string {
  const s = normalizeUnicodeNFC(input);
  let out = "";
  const chars = Array.from(s);

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (DEVA_VOWELS[ch]) {
      out += DEVA_VOWELS[ch];
      continue;
    }
    if (DEVA_CONSONANTS[ch]) {
      let base = DEVA_CONSONANTS[ch];
      const next = chars[i + 1];
      if (next === NUKTA) {
        if (ch === "ज") base = "z";
        else if (ch === "फ") base = "f";
        else if (ch === "ड") base = "r";
        else if (ch === "ढ") base = "rh";
        else if (ch === "क") base = "q";
        i++;
      }
      const after = chars[i + 1];
      if (after === HALANT) {
        out += base;
        i++; // skip halant (suppresses inherent 'a')
      } else if (after && DEVA_MATRAS[after]) {
        out += base + DEVA_MATRAS[after];
        i++;
      } else {
        // Check word-final schwa deletion in Hindi/Hinglish (e.g. घर -> ghar, आज -> aaj)
        const isLastDeva =
          i === chars.length - 1 ||
          (!DEVA_CONSONANTS[chars[i + 1]] &&
            !DEVA_VOWELS[chars[i + 1]] &&
            !DEVA_MATRAS[chars[i + 1]] &&
            chars[i + 1] !== HALANT);
        out += base + (isLastDeva ? "" : "a");
      }
      continue;
    }
    if (ANUSVARA_CANDRA.has(ch)) {
      out += "n";
      continue;
    }
    if (ch === VISARGA) {
      out += "h";
      continue;
    }
    if (DEVA_MATRAS[ch]) {
      out += DEVA_MATRAS[ch];
      continue;
    }
    // Zero-width joiners or digits/latin mixed inside token
    if (ch !== "\u200D" && ch !== "\u200C") {
      out += ch;
    }
  }
  return out;
}

/**
 * Fold Latin diacritics for comparison only ("edición" = "edicion",
 * "über" = "uber", "fröken" = "froken"). Non-Latin text is returned unchanged.
 */
function foldLatinDiacritics(text: string): string {
  if (!/[\u00C0-\u024F]/.test(text)) return text;
  return text
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ø/g, "o")
    .replace(/đ/g, "d")
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
}

/** Comparison-only Arabic-script cleanup for Urdu tokens the lexicon can't convert. */
function normalizeArabicScript(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ةه]/g, "ہ")
    .replace(/[أإآ]/g, "ا")
    .replace(/ۓ/g, "ے");
}

/** Canonicalize Latin or transliterated Indic token into a phonetic key for cross-script comparison. */
export function canonicalizePhoneticToken(rawToken: string): string {
  const nfc = normalizeUnicodeNFC(rawToken)
    .replace(/[\uFEFF\u200B-\u200D]/g, "")
    .toLowerCase();
  if (!nfc) return "";

  let source = nfc;
  // Urdu-script Hindustani ("آج میں آپ کو…") goes through Devanagari so it
  // compares with Hindi and Romanized Hinglish takes of the same line.
  if (!DEVANAGARI_RE.test(source) && hasUrduScript(source)) {
    const core = source.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
    const converted = core ? convertUrduTokenToDevanagari(core) : null;
    source =
      converted && converted.converted && DEVANAGARI_RE.test(converted.text)
        ? converted.text
        : normalizeArabicScript(core);
  }
  // Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada and Malayalam
  // fold onto Devanagari by Unicode block offset, then share its phonetic path.
  if (NON_DEVANAGARI_INDIC_RE.test(source)) {
    source = brahmicToDevanagari(source);
  }
  const isDeva = DEVANAGARI_RE.test(source);
  let text = isDeva ? transliterateDevanagariToPhonetic(source) : foldLatinDiacritics(source);

  // Strip surrounding punctuation while preserving inner apostrophes only long enough
  text = text.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
  if (!text) return "";

  // Anything still outside Latin (Arabic letters the Urdu lexicon couldn't
  // convert, rare Indic signs) keeps its NFC script form unchanged.
  if (/[^\u0000-\u024F]/.test(text)) {
    return text;
  }

  // Phonetic canonicalization bridging Hinglish Roman spellings & Devanagari transliterations:
  // e.g. "hoon"/"hūn"/"हूँ" -> "hun", "aaj"/"आज" -> "aj", "main"/"मैं" -> "men", "rahaa"/"रहा" -> "raha"
  text = text
    .replace(/aa+/g, "a")
    .replace(/ee+/g, "i")
    .replace(/ii+/g, "i")
    .replace(/oo+/g, "u")
    .replace(/uu+/g, "u")
    .replace(/ai/g, "e")
    .replace(/au/g, "o")
    .replace(/ei/g, "e")
    .replace(/ph/g, "f")
    .replace(/sh/g, "s")
    .replace(/chh/g, "ch")
    .replace(/w/g, "v")
    .replace(/q/g, "k")
    .replace(/z/g, "j")
    .replace(/([a-z])\1+/g, "$1");

  // Harmonize aspirated Hindi stops for minor Roman spelling variance ("ghar"/"gar", "bhi"/"bi" careful)
  // Keep aspiration distinct on short English words unless word >= 3 chars or Indic-like, or unify trailing vowels:
  // Actually only normalize trailing schwa/nasal `-in`/`-en` on known Hinglish endings and `gh`->`g`, `bh`->`b`, `dh`->`d`, `th`->`t`, `kh`->`k` ONLY on Indic transliterations / multi-char Hinglish forms?
  // Wait: "the" vs "te" must NOT collide! Only normalize `dh`/`bh`/`gh`/`kh` when followed by a vowel or at end (`ghar`==`gar`, `bhi` stays distinct from `be` via vowel).
  text = text
    .replace(/^(g|b|k|d)h/g, "$1")
    .replace(/(g|b|k|d)h$/g, "$1")
    .replace(/^m[ae]in$/g, "men")
    .replace(/^h[au]n$/g, "hun")
    .replace(/^h[ae]n?$/g, "he")
    // Spoken-alike demonstratives ASR writes either way: "ये"/"यह"/"yeh",
    // "वो"/"वह"/"woh".
    .replace(/^y(?:ah|eh|e)$/g, "ye")
    .replace(/^v(?:ah|oh|o)$/g, "vo");

  return text;
}

export interface CanonicalWordPiece {
  /** Index of the source word in the input array. */
  wordIndex: number;
  wordId: number;
  rawText: string;
  /** Surface normalized lowercase/NFC word (with contraction kept intact or stripped of outer punct). */
  surfaceNorm: string;
  /** Expanded canonical token sequence for comparison (1-to-many for contractions like "I'm" -> ["i", "am"]). */
  canonicalTokens: string[];
  hasSentenceEndPunct: boolean;
  hasIncompleteDash: boolean;
  hasEllipsis: boolean;
  /**
   * "Urdu" tokens are compared through their Devanagari transliteration, so
   * they behave like Devanagari for cross-script matching. "CJK" tokens are
   * compared one character at a time (Whisper's word boundaries vary there).
   */
  script: "Devanagari" | "Latin" | "Mixed" | "OtherIndic" | "Urdu" | "CJK" | "Numeric";
}

/** True for pieces whose canonical tokens are phonetic forms of an Indic script. */
export function isIndicPhoneticPiece(piece: Pick<CanonicalWordPiece, "script">): boolean {
  return (
    piece.script === "Devanagari" ||
    piece.script === "Mixed" ||
    piece.script === "Urdu" ||
    piece.script === "OtherIndic"
  );
}

// Latin . ! ?, Devanagari danda, Urdu full stop / question mark, CJK full-width marks.
const SENTENCE_END_PUNCT_RE = /[.!?।\u0964\u0965۔؟。！？．]+["'”’»)\]」』]*$/u;
const ELLIPSIS_END_RE = /(?:\.{2,}|…|⋯)["'”’»)\]」』]*$/u;
const DASH_END_RE = /[\-—–―‐]+$/u;
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const OTHER_INDIC_RE =
  /[\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]/;

export function detectTokenScript(text: string): CanonicalWordPiece["script"] {
  const hasDeva = DEVANAGARI_RE.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (hasDeva && hasLatin) return "Mixed";
  if (hasDeva) return "Devanagari";
  if (OTHER_INDIC_RE.test(text)) return "OtherIndic";
  if (hasUrduScript(text)) return "Urdu";
  if (CJK_CHAR_RE.test(text)) return "CJK";
  if (hasLatin) return "Latin";
  return "Numeric";
}

export function normalizeWordForComparison(
  rawText: string,
  wordIndex: number,
  wordId: number
): CanonicalWordPiece {
  const nfc = normalizeUnicodeNFC(rawText).trim();
  const hasEllipsis = ELLIPSIS_END_RE.test(nfc);
  const hasSentenceEndPunct = !hasEllipsis && SENTENCE_END_PUNCT_RE.test(nfc);
  const hasIncompleteDash = DASH_END_RE.test(nfc);

  const stripped = nfc.toLowerCase().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}'’\-]+$/gu, "");

  let canonicalTokens: string[];
  const expansion = ENGLISH_EXPANSIONS[stripped];
  if (expansion) {
    canonicalTokens = expansion.map((t) => canonicalizePhoneticToken(t)).filter(Boolean);
  } else {
    const parts = stripped.split(/['’\-]+/).filter(Boolean);
    if (parts.length > 1 && ENGLISH_EXPANSIONS[stripped]) {
      canonicalTokens = ENGLISH_EXPANSIONS[stripped].slice();
    } else if (CJK_CHAR_RE.test(stripped)) {
      // Chinese/Japanese: Whisper may emit "今天", "今天我" or "今" "天" for the
      // same speech, so compare character by character.
      canonicalTokens = Array.from(stripped).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
    } else {
      const single = canonicalizePhoneticToken(stripped);
      canonicalTokens = single ? [single] : [];
    }
  }

  return {
    wordIndex,
    wordId,
    rawText,
    surfaceNorm: stripped,
    canonicalTokens,
    hasSentenceEndPunct,
    hasIncompleteDash,
    hasEllipsis,
    script: detectTokenScript(nfc),
  };
}

/** Normalized Levenshtein similarity in [0, 1] between two strings. */
export function stringSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;
  if (Math.abs(la - lb) > Math.max(la, lb) * 0.6) return 0;

  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  const dist = prev[lb];
  return 1 - dist / Math.max(la, lb);
}

const VOWEL_START_RE = /^[aeiou]/;

export function tokensRoughlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3) return false;
  // Deictic vowel prefixes change meaning, not spelling: Kannada/Tamil/
  // Telugu "idu/adu/edu" (this/that/which), Hindi "iska/uska", Bengali
  // "eta/ota". Words that differ in their opening vowel are different words.
  if (a[0] !== b[0] && VOWEL_START_RE.test(a) && VOWEL_START_RE.test(b)) return false;
  return stringSimilarity(a, b) >= 0.78;
}

/** Canonical form of each raw entry (raw spelling kept too, for safety). */
function buildCanonicalSet(raw: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const w of raw) {
    out.add(w);
    const canonical = canonicalizePhoneticToken(w);
    if (canonical) out.add(canonical);
  }
  return out;
}

/** Function words excluded from content-overlap uniqueness claims (canonical tokens). */
export const MULTILINGUAL_STOPWORDS: ReadonlySet<string> = buildCanonicalSet(RAW_STOPWORDS);

/** Words that strongly signal an incomplete / cut-off phrase at the end (canonical tokens). */
export const INCOMPLETE_TRAILING_WORDS: ReadonlySet<string> = buildCanonicalSet(
  RAW_INCOMPLETE_TRAILING_WORDS
);

// ---------------------------------------------------------------------------
// Per-language word lists for duplicate-take detection (comparison only).
//
// The base lists above cover English + Hindi/Hinglish. Each supported
// transcript language adds its own function words, cut-off words, clause
// joiners and self-correction markers. Lists are kept per language rather
// than merged into one global set, because a function word in one language
// is a content word in another (German "das" vs Hindi "दस" = "ten").
// ---------------------------------------------------------------------------

type ProfileLang =
  | "es"
  | "fr"
  | "de"
  | "pt"
  | "sv"
  | "mr"
  | "ur"
  | "zh"
  | "bn"
  | "ta"
  | "te"
  | "kn"
  | "ml"
  | "gu"
  | "pa"
  | "as"
  | "or";

const EXTRA_STOPWORDS: Record<ProfileLang, readonly string[]> = {
  es: [
    "el",
    "la",
    "los",
    "las",
    "un",
    "una",
    "unos",
    "unas",
    "lo",
    "al",
    "del",
    "de",
    "y",
    "e",
    "o",
    "u",
    "que",
    "en",
    "con",
    "por",
    "para",
    "es",
    "son",
    "era",
    "fue",
    "ser",
    "estar",
    "esta",
    "este",
    "esto",
    "eso",
    "ese",
    "esa",
    "mi",
    "mis",
    "tu",
    "tus",
    "su",
    "sus",
    "yo",
    "nos",
    "les",
    "le",
    "se",
    "me",
    "te",
    "muy",
    "mas",
    "pero",
    "como",
    "ya",
    "no",
    "si",
    "hay",
    "voy",
    "vamos",
    "va",
  ],
  fr: [
    "le",
    "la",
    "les",
    "l",
    "un",
    "une",
    "des",
    "du",
    "de",
    "d",
    "et",
    "ou",
    "que",
    "qu",
    "qui",
    "en",
    "dans",
    "sur",
    "pour",
    "avec",
    "par",
    "est",
    "sont",
    "suis",
    "c",
    "ce",
    "cette",
    "ces",
    "je",
    "j",
    "tu",
    "il",
    "elle",
    "on",
    "nous",
    "vous",
    "ils",
    "elles",
    "mon",
    "ma",
    "mes",
    "ton",
    "ta",
    "son",
    "sa",
    "ses",
    "ne",
    "pas",
    "plus",
    "tres",
    "mais",
    "donc",
    "y",
    "a",
    "au",
    "aux",
    "vais",
    "va",
  ],
  de: [
    "der",
    "die",
    "das",
    "den",
    "dem",
    "des",
    "ein",
    "eine",
    "einen",
    "einem",
    "einer",
    "und",
    "oder",
    "aber",
    "dass",
    "zu",
    "zum",
    "zur",
    "mit",
    "von",
    "vom",
    "fur",
    "auf",
    "an",
    "am",
    "im",
    "in",
    "ist",
    "sind",
    "war",
    "bin",
    "hat",
    "haben",
    "habe",
    "ich",
    "du",
    "er",
    "sie",
    "es",
    "wir",
    "ihr",
    "euch",
    "mein",
    "meine",
    "dein",
    "sein",
    "nicht",
    "auch",
    "so",
    "wie",
    "man",
    "noch",
    "schon",
    "nur",
    "jetzt",
    "hier",
    "da",
  ],
  pt: [
    "o",
    "a",
    "os",
    "as",
    "um",
    "uma",
    "uns",
    "umas",
    "de",
    "do",
    "da",
    "dos",
    "das",
    "e",
    "ou",
    "que",
    "em",
    "no",
    "na",
    "nos",
    "nas",
    "com",
    "por",
    "para",
    "pra",
    "e",
    "sao",
    "era",
    "foi",
    "eu",
    "voce",
    "ele",
    "ela",
    "nos",
    "eles",
    "meu",
    "minha",
    "seu",
    "sua",
    "isso",
    "isto",
    "esse",
    "essa",
    "este",
    "esta",
    "nao",
    "mais",
    "mas",
    "muito",
    "se",
    "me",
    "te",
    "vou",
    "vai",
  ],
  sv: [
    "och",
    "att",
    "en",
    "ett",
    "den",
    "det",
    "de",
    "som",
    "pa",
    "for",
    "med",
    "av",
    "till",
    "i",
    "ar",
    "var",
    "har",
    "hade",
    "jag",
    "du",
    "han",
    "hon",
    "vi",
    "ni",
    "dom",
    "min",
    "mitt",
    "mina",
    "din",
    "sin",
    "inte",
    "sa",
    "men",
    "eller",
    "om",
    "kan",
    "ska",
    "nu",
    "har",
    "da",
    "bara",
    "ocksa",
  ],
  mr: [
    "आहे",
    "आहेत",
    "होता",
    "होती",
    "होते",
    "आणि",
    "व",
    "हे",
    "ही",
    "हा",
    "तो",
    "ती",
    "ते",
    "मी",
    "तू",
    "आम्ही",
    "तुम्ही",
    "आपण",
    "ला",
    "ना",
    "ने",
    "चा",
    "ची",
    "चे",
    "च्या",
    "मध्ये",
    "पण",
    "किंवा",
    "की",
    "तर",
    "नाही",
    "म्हणून",
    "काय",
    "एक",
    "तर",
    "पण",
    "सुद्धा",
    "पण",
    "हो",
    "जे",
    "जो",
    "जी",
  ],
  ur: [
    "ہے",
    "ہیں",
    "تھا",
    "تھی",
    "تھے",
    "کا",
    "کی",
    "کے",
    "کو",
    "سے",
    "میں",
    "پر",
    "اور",
    "یا",
    "یہ",
    "وہ",
    "تو",
    "بھی",
    "نہیں",
    "کہ",
    "ہم",
    "آپ",
    "تم",
    "ہو",
    "کر",
    "گا",
    "گی",
    "گے",
    "ایک",
    "جو",
    "اب",
    "آج",
  ],
  zh: [
    "的",
    "了",
    "是",
    "我",
    "你",
    "他",
    "她",
    "它",
    "们",
    "在",
    "和",
    "就",
    "也",
    "都",
    "这",
    "那",
    "一",
    "个",
    "有",
    "不",
    "吧",
    "吗",
    "呢",
    "啊",
    "把",
    "给",
    "跟",
    "很",
    "会",
    "要",
    "说",
    "着",
    "过",
    "还",
    "又",
    "到",
    "对",
    "让",
    "被",
    "从",
  ],
  // Starter lists for native-script Indian languages: written without a
  // published source and NOT yet checked by native speakers (keep small).
  bn: [
    "আমি",
    "তুমি",
    "আপনি",
    "সে",
    "আমরা",
    "তোমরা",
    "ও",
    "এবং",
    "আর",
    "কিন্তু",
    "বা",
    "যে",
    "এই",
    "সেই",
    "ওই",
    "এটা",
    "সেটা",
    "হয়",
    "হচ্ছে",
    "ছিল",
    "আছে",
    "না",
    "নয়",
    "তো",
    "কি",
    "কী",
    "একটা",
    "একটি",
    "এর",
    "কে",
    "থেকে",
    "দিয়ে",
    "জন্য",
    "মধ্যে",
  ],
  ta: [
    "நான்",
    "நீ",
    "நீங்க",
    "நீங்கள்",
    "அவன்",
    "அவள்",
    "அவர்",
    "நாம்",
    "நாங்க",
    "இது",
    "அது",
    "இந்த",
    "அந்த",
    "ஒரு",
    "மற்றும்",
    "ஆனா",
    "ஆனால்",
    "என்று",
    "இல்லை",
    "தான்",
    "கூட",
    "எல்லாம்",
    "இருக்கு",
  ],
  te: [
    "నేను",
    "నువ్వు",
    "మీరు",
    "అతను",
    "ఆమె",
    "మనం",
    "మేము",
    "ఇది",
    "అది",
    "ఈ",
    "ఆ",
    "ఒక",
    "మరియు",
    "కానీ",
    "అని",
    "లేదు",
    "కూడా",
    "ఉంది",
    "ఉన్నాయి",
    "చాలా",
    "నా",
    "మీ",
  ],
  kn: [
    "ನಾನು",
    "ನೀನು",
    "ನೀವು",
    "ಅವನು",
    "ಅವಳು",
    "ಅವರು",
    "ನಾವು",
    "ಇದು",
    "ಅದು",
    "ಈ",
    "ಆ",
    "ಒಂದು",
    "ಮತ್ತು",
    "ಆದರೆ",
    "ಅಂತ",
    "ಇಲ್ಲ",
    "ಕೂಡ",
    "ಇದೆ",
    "ತುಂಬಾ",
    "ನನ್ನ",
    "ನಿಮ್ಮ",
  ],
  ml: [
    "ഞാൻ",
    "നീ",
    "നിങ്ങൾ",
    "അവൻ",
    "അവൾ",
    "അവർ",
    "നമ്മൾ",
    "ഞങ്ങൾ",
    "ഇത്",
    "അത്",
    "ഈ",
    "ആ",
    "ഒരു",
    "പക്ഷേ",
    "എന്ന്",
    "ഇല്ല",
    "ആണ്",
    "ഉണ്ട്",
    "എന്റെ",
    "നിങ്ങളുടെ",
    "വളരെ",
  ],
  gu: [
    "હું",
    "તું",
    "તમે",
    "તે",
    "અમે",
    "આપણે",
    "આ",
    "એ",
    "એક",
    "અને",
    "પણ",
    "કે",
    "છે",
    "હતું",
    "હતો",
    "હતી",
    "નથી",
    "ના",
    "મારું",
    "તમારું",
    "માં",
    "થી",
    "નો",
    "ની",
    "નું",
    "ને",
    "તો",
  ],
  pa: [
    "ਮੈਂ",
    "ਤੂੰ",
    "ਤੁਸੀਂ",
    "ਉਹ",
    "ਅਸੀਂ",
    "ਇਹ",
    "ਇੱਕ",
    "ਅਤੇ",
    "ਤੇ",
    "ਪਰ",
    "ਕਿ",
    "ਹੈ",
    "ਹਨ",
    "ਸੀ",
    "ਨਹੀਂ",
    "ਦਾ",
    "ਦੀ",
    "ਦੇ",
    "ਨੂੰ",
    "ਤੋਂ",
    "ਵਿੱਚ",
    "ਮੇਰਾ",
    "ਤੁਹਾਡਾ",
    "ਵੀ",
    "ਤਾਂ",
  ],
  as: [
    "মই",
    "তুমি",
    "আপুনি",
    "সি",
    "তাই",
    "আমি",
    "এইটো",
    "সেইটো",
    "এই",
    "সেই",
    "এটা",
    "আৰু",
    "কিন্তু",
    "যে",
    "আছে",
    "আছিল",
    "নাই",
    "নহয়",
    "মোৰ",
    "আপোনাৰ",
    "ত",
    "পৰা",
    "বাবে",
  ],
  or: [
    "ମୁଁ",
    "ତୁମେ",
    "ଆପଣ",
    "ସେ",
    "ଆମେ",
    "ଏହି",
    "ସେହି",
    "ଏକ",
    "ଏବଂ",
    "ଓ",
    "କିନ୍ତୁ",
    "ଯେ",
    "ଅଛି",
    "ନାହିଁ",
    "ମୋର",
    "ଆପଣଙ୍କ",
    "ରେ",
    "ରୁ",
    "ପାଇଁ",
  ],
};

const EXTRA_INCOMPLETE_TRAILING: Record<ProfileLang, readonly string[]> = {
  es: [
    "de",
    "la",
    "el",
    "los",
    "las",
    "que",
    "y",
    "a",
    "en",
    "con",
    "para",
    "por",
    "un",
    "una",
    "mi",
    "su",
    "como",
    "porque",
  ],
  fr: [
    "de",
    "le",
    "la",
    "les",
    "un",
    "une",
    "et",
    "que",
    "pour",
    "avec",
    "dans",
    "a",
    "je",
    "mon",
    "ma",
    "parce",
    "comme",
  ],
  de: [
    "der",
    "die",
    "das",
    "den",
    "dem",
    "ein",
    "eine",
    "und",
    "zu",
    "mit",
    "fur",
    "von",
    "dass",
    "ich",
    "mein",
    "meine",
    "weil",
    "wie",
  ],
  pt: [
    "de",
    "o",
    "a",
    "os",
    "as",
    "um",
    "uma",
    "e",
    "que",
    "para",
    "com",
    "em",
    "no",
    "na",
    "meu",
    "minha",
    "porque",
    "como",
  ],
  sv: [
    "och",
    "att",
    "en",
    "ett",
    "den",
    "det",
    "pa",
    "for",
    "med",
    "av",
    "till",
    "som",
    "jag",
    "min",
    "mitt",
    "eftersom",
    "hur",
  ],
  mr: [
    "आणि",
    "की",
    "ला",
    "चा",
    "ची",
    "चे",
    "च्या",
    "मध्ये",
    "पण",
    "तर",
    "एक",
    "माझा",
    "माझी",
    "माझे",
    "कारण",
  ],
  ur: [
    "اور",
    "کہ",
    "کا",
    "کی",
    "کے",
    "کو",
    "سے",
    "میں",
    "پر",
    "ایک",
    "میرا",
    "میری",
    "کیونکہ",
    "اگر",
  ],
  zh: [
    "的",
    "和",
    "在",
    "是",
    "把",
    "给",
    "跟",
    "就",
    "我",
    "因为",
    "所以",
    "如果",
    "一个",
    "这个",
    "那个",
  ],
  // Starter lists for native-script Indian languages: written without a
  // published source and NOT yet checked by native speakers (keep small).
  bn: ["এবং", "আর", "কিন্তু", "যে", "এর", "কে", "থেকে", "জন্য", "একটা", "আমার", "কারণ"],
  ta: ["ஒரு", "இந்த", "அந்த", "மற்றும்", "ஆனா", "என்று", "என்", "உங்க", "ஏன்னா"],
  te: ["ఒక", "ఈ", "ఆ", "మరియు", "కానీ", "అని", "నా", "మీ", "ఎందుకంటే"],
  kn: ["ಒಂದು", "ಈ", "ಆ", "ಮತ್ತು", "ಆದರೆ", "ನನ್ನ", "ನಿಮ್ಮ", "ಯಾಕಂದ್ರೆ"],
  ml: ["ഒരു", "ഈ", "ആ", "പക്ഷേ", "എന്റെ", "നിങ്ങളുടെ", "കാരണം"],
  gu: ["અને", "કે", "એક", "મારું", "તમારું", "માં", "નો", "ની", "નું", "ને", "કારણ"],
  pa: ["ਅਤੇ", "ਕਿ", "ਇੱਕ", "ਦਾ", "ਦੀ", "ਦੇ", "ਨੂੰ", "ਤੋਂ", "ਵਿੱਚ", "ਮੇਰਾ", "ਕਿਉਂਕਿ"],
  as: ["আৰু", "কিন্তু", "যে", "এটা", "মোৰ", "আপোনাৰ", "কাৰণ"],
  or: ["ଏବଂ", "ଓ", "କିନ୍ତୁ", "ଯେ", "ଏକ", "ମୋର", "ଆପଣଙ୍କ", "କାରଣ"],
};

const BASE_CLAUSE_JOINERS = ["and", "or", "aur", "but", "then", "phir", "fir", "lekin", "ya", "so"];
const EXTRA_CLAUSE_JOINERS: Record<ProfileLang, readonly string[]> = {
  es: ["y", "e", "o", "pero", "luego", "entonces", "despues"],
  fr: ["et", "ou", "mais", "puis", "ensuite", "alors"],
  de: ["und", "oder", "aber", "dann", "danach", "sondern"],
  pt: ["e", "ou", "mas", "depois", "entao"],
  sv: ["och", "eller", "men", "sedan", "sen", "sa"],
  mr: ["आणि", "व", "पण", "किंवा", "मग", "नंतर"],
  ur: ["اور", "یا", "لیکن", "پھر", "مگر"],
  zh: ["和", "然后", "但是", "还有", "或者", "而且", "所以"],
  // Starter lists for native-script Indian languages: written without a
  // published source and NOT yet checked by native speakers (keep small).
  bn: ["এবং", "আর", "কিন্তু", "তারপর", "তখন", "বা"],
  ta: ["மற்றும்", "ஆனா", "ஆனால்", "அப்புறம்", "பிறகு"],
  te: ["మరియు", "కానీ", "తర్వాత", "లేదా"],
  kn: ["ಮತ್ತು", "ಆದರೆ", "ಆಮೇಲೆ", "ಅಥವಾ"],
  ml: ["പക്ഷേ", "പിന്നെ", "അല്ലെങ്കിൽ", "എന്നിട്ട്"],
  gu: ["અને", "પણ", "પછી", "અથવા"],
  pa: ["ਅਤੇ", "ਤੇ", "ਪਰ", "ਫਿਰ", "ਜਾਂ"],
  as: ["আৰু", "কিন্তু", "তাৰপিছত", "নাইবা"],
  or: ["ଏବଂ", "ଓ", "କିନ୍ତୁ", "ତାପରେ", "କିମ୍ବା"],
};

/**
 * Words a speaker says between a slip and its correction ("turn left, no,
 * turn right"; "आज, नहीं, कल"). Multi-word markers are matched by their last
 * word, which is how the restart detector sees them.
 */
const BASE_CORRECTION_MARKERS = [
  "no",
  "sorry",
  "mean",
  "rather",
  "actually",
  "wait",
  "oops",
  "nahi",
  "nahin",
  "नहीं",
  "सॉरी",
  "matlab",
  "मतलब",
  "yani",
  "यानी",
  "galat",
  "गलत",
];
const EXTRA_CORRECTION_MARKERS: Record<ProfileLang, readonly string[]> = {
  es: ["no", "perdon", "digo", "mejor", "bueno"],
  fr: ["non", "pardon", "enfin", "plutot", "pardonnez"],
  de: ["nein", "nee", "sorry", "meine", "quatsch", "also"],
  pt: ["nao", "desculpa", "digo", "melhor"],
  sv: ["nej", "forlat", "menar", "alltsa"],
  mr: ["नाही", "सॉरी", "म्हणजे", "चुकलं", "चुकले"],
  ur: ["نہیں", "سوری", "مطلب", "یعنی", "غلط"],
  zh: ["不对", "不是", "我是说", "应该是", "对不起", "说错了"],
  // Starter lists for native-script Indian languages: written without a
  // published source and NOT yet checked by native speakers (keep small).
  bn: ["না", "সরি", "মানে", "ভুল"],
  ta: ["இல்ல", "இல்லை", "சாரி", "அதாவது", "தப்பு"],
  te: ["కాదు", "లేదు", "సారీ", "అంటే", "తప్పు"],
  kn: ["ಇಲ್ಲ", "ಅಲ್ಲ", "ಸಾರಿ", "ಅಂದ್ರೆ", "ತಪ್ಪು"],
  ml: ["അല്ല", "ഇല്ല", "സോറി", "അതായത്", "തെറ്റി"],
  gu: ["ના", "નહીં", "સોરી", "એટલે", "ખોટું"],
  pa: ["ਨਹੀਂ", "ਸੌਰੀ", "ਮਤਲਬ", "ਗਲਤ"],
  as: ["নহয়", "নাই", "ছৰী", "মানে", "ভুল"],
  or: ["ନା", "ନାହିଁ", "ସରି", "ମାନେ", "ଭୁଲ"],
};

export interface DuplicateLanguageProfile {
  language: TranscriptLanguage;
  stopwords: ReadonlySet<string>;
  incompleteTrailing: ReadonlySet<string>;
  clauseJoiners: ReadonlySet<string>;
  correctionMarkers: ReadonlySet<string>;
}

function extrasFor(language: TranscriptLanguage): ProfileLang[] {
  const base = resolveAsrLanguageMode(language);
  switch (base) {
    case "hinglish":
    case "hi":
      // Hinglish ASR sometimes writes Urdu script; Urdu words fold into Hindi.
      return ["ur"];
    case "en":
      return [];
    case "mr":
      return ["mr"];
    case "ur":
      return ["ur"];
    case "es":
    case "fr":
    case "de":
    case "pt":
    case "sv":
    case "zh":
      return [base];
    case "bn":
    case "ta":
    case "te":
    case "kn":
    case "ml":
    case "gu":
    case "pa":
    case "as":
    case "or":
      return [base];
    case "auto":
    default:
      return ["es", "fr", "de", "pt", "sv", "mr", "ur", "zh"];
  }
}

const profileCache = new Map<TranscriptLanguage, DuplicateLanguageProfile>();

/** Word lists used by duplicate-take detection for one transcript language. */
export function getDuplicateLanguageProfile(
  language: TranscriptLanguage = "hinglish"
): DuplicateLanguageProfile {
  const cached = profileCache.get(language);
  if (cached) return cached;
  const extras = extrasFor(language);
  // Hindi function words collide with words of other languages once
  // canonicalized ("app" = "aap", "das" = "दस"), so only Indic-language and
  // mixed/auto transcripts use them. Native-script Indian languages (bn, ta,
  // te, kn, ml, gu, pa, as) fold to the same phonetic keys, so they take the
  // English base (spoken English is common there) plus their own list only.
  const indic = ["hinglish", "hi", "mr", "ur", "auto"].includes(resolveAsrLanguageMode(language));
  const collect = (base: readonly string[], table: Record<ProfileLang, readonly string[]>) =>
    buildCanonicalSet([...base, ...extras.flatMap((l) => table[l])]);
  const profile: DuplicateLanguageProfile = {
    language,
    stopwords: collect(indic ? RAW_STOPWORDS : RAW_ENGLISH_STOPWORDS, EXTRA_STOPWORDS),
    incompleteTrailing: collect(
      indic ? RAW_INCOMPLETE_TRAILING_WORDS : RAW_ENGLISH_INCOMPLETE_TRAILING,
      EXTRA_INCOMPLETE_TRAILING
    ),
    clauseJoiners: collect(BASE_CLAUSE_JOINERS, EXTRA_CLAUSE_JOINERS),
    correctionMarkers: collect(BASE_CORRECTION_MARKERS, EXTRA_CORRECTION_MARKERS),
  };
  profileCache.set(language, profile);
  return profile;
}

/**
 * A token that can carry meaning: not a function word, and either two or
 * more letters or a single CJK character (one Han character is a word).
 */
export function isMeaningfulToken(token: string, stopwords: ReadonlySet<string>): boolean {
  if (!token || stopwords.has(token)) return false;
  return token.length >= 2 || CJK_CHAR_RE.test(token);
}
