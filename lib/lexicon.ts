/**
 * HotScript Reviewed Multilingual & Hindi/Hinglish Disfluency Lexicon.
 *
 * Strictly separates unambiguous vocal hesitations ("confirmed") from
 * context-dependent conversational discourse markers ("possible").
 * Full source & licence provenance is tracked per entry and documented in
 * `docs/HINDI-FILLER-LEXICON-SOURCES.md`.
 */

import { normalizeUnicodeNFC } from "./unicode";
import { indicRomanModeFor, isTranscriptLanguage } from "./languages";
import { transliterateBrahmicToRoman } from "./indicRoman";

export type LinguisticCategory =
  | "filled-pause"
  | "hesitation-marker"
  | "interjection"
  | "repetition"
  | "false-start"
  | "prolongation"
  | "self-correction"
  | "acoustic-only";

export type ConfidenceClass = "confirmed" | "possible";

/** "Indic" = an Indian script other than Devanagari (Bengali, Tamil, …). */
export type LexiconScript = "Devanagari" | "Latin" | "Han" | "Mixed" | "Indic";

export interface LexiconEntry {
  expression: string;
  normalized: string;
  language: string;
  script: LexiconScript;
  category: LinguisticCategory;
  confidence: ConfidenceClass;
  source: string;
  sourceReference: string;
  licenceNote: string;
  builtIn: true;
  /** False for starter entries no native speaker has checked yet. */
  reviewed: boolean;
}

/**
 * Unicode-aware token normalizer for matching ONLY (never mutates `word.text`):
 * - Applies lossless NFC normalization.
 * - Strips accidental boundary BOM / zero-width space while preserving
 *   meaningful internal ZWJ (U+200D) and ZWNJ (U+200C) inside conjuncts.
 * - Lowercases Latin letters.
 * - Trims leading/trailing Unicode punctuation while keeping Devanagari `\p{M}` marks.
 */
export function normalizeFillerToken(text: string): string {
  return normalizeUnicodeNFC(text)
    .replace(/\uFEFF/g, "")
    .replace(/^[\u200B]+|[\u200B]+$/g, "")
    .toLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}\-—–]+$/gu, "")
    .replace(/^[\-—–]+|[\-—–]+$/g, "");
}

/** Trim outer punctuation WITHOUT stripping trailing dashes (needed for false-start detection like `बिल्-`, `जा—`). */
export function normalizeTokenPreservingDash(text: string): string {
  return normalizeUnicodeNFC(text)
    .replace(/\uFEFF/g, "")
    .toLowerCase()
    .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}\-—–]+$/gu, "");
}

function makeEntry(
  expression: string,
  language: string,
  script: LexiconScript,
  category: LinguisticCategory,
  confidence: ConfidenceClass,
  source: string,
  sourceReference: string,
  licenceNote: string
): LexiconEntry {
  return {
    expression,
    normalized: normalizeFillerToken(expression),
    language,
    script,
    category,
    confidence,
    source,
    sourceReference,
    licenceNote,
    builtIn: true,
    reviewed: true,
  };
}

const DISCO_REF = "DISCO Hindi (vineet2104/DISCO data/labeled-data/Hindi.xlsx)";
const DISCO_LIC = "CC BY 4.0";
const HINDI_ASR_REF = "Ashish-AI-ML/hindi_asr_project disfluency/lexicon.py";
const HINDI_PAT_REF = "dhruvsaini0001/disfluencies Speech Disfluencies List - Sheet1.csv";
const RESEARCH_ONLY_NOTE =
  "Reviewed & curated independently (no unlicensed third-party data bundled)";
const ERM_REF = "dougcalobrisi/erm src/erm/fillers.py";
const ERM_LIC = "MIT License";
const UPSTREAM_REF = "HotScript / ReScript multilingual baseline";

/**
 * Valid Hindi words & pronouns that MUST NEVER be misclassified as fillers
 * even when an external lexicon loosely lists overlapping forms (e.g. "हम" [we],
 * "हूँ" [am], single vowels "आ"/"ए"/"ओ").
 */
export const PROTECTED_HINDI_WORDS = new Set<string>([
  "हम",
  "हमें",
  "हमारा",
  "हमारी",
  "हमारे",
  "हमने",
  "हूँ",
  "हूं",
  "है",
  "हैं",
  "था",
  "थी",
  "थे",
  "आ",
  "इ",
  "ई",
  "उ",
  "ऊ",
  "ए",
  "ऐ",
  "ओ",
  "औ",
]);

/**
 * Legitimate Hindi grammatical / distributive / expressive reduplications
 * (noted in WILDRE 2024 `2024.wildre-1.1`) that must NOT be misflagged as
 * stutter repetitions.
 */
export const HINDI_LEXICAL_REDUPLICATIONS = new Set<string>([
  "धीरे",
  "दिरे",
  "अलग",
  "साथ",
  "बार",
  "कभी",
  "हर",
  "सब",
  "छोटे",
  "बड़े",
  "नए",
  "नये",
  "अच्छे",
  "बूँद",
  "कदम",
  "पल",
  "दिन",
  "रात",
  "घर",
  "गांव",
  "पास",
  "दूर",
  "आगे",
  "पीछे",
  "ऊपर",
  "नीचे",
  "कम",
  "ज्यादा",
  "ज़्यादा",
  "बहुत",
  "कुछ",
  "थोड़े",
  "एक",
  "दो",
  "तीन",
  "बिल्कुल",
  "ठीक",
  "क्या",
  "कौन",
  "कहाँ",
]);

export const BUILTIN_CONFIRMED_LEXICON: readonly LexiconEntry[] = [
  // Hindi / Devanagari pure filled pauses (verified against DISCO + research lexicons)
  // Note: bare single-letter "अ" without anusvara/candrabindu is intentionally
  // excluded because ASR chunk cutoffs can emit truncated words ("अ..." from "अगर").
  makeEntry(
    "अं",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "अँ",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry("उम", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("उम्", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("उम्म", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("अम", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("अम्म", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("उह", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("अह", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry(
    "उहं",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "हम्",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry("हम्म", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry(
    "ह्म्म",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "HotScript Curated",
    "Devanagari orthographic variant of हम्म",
    "Original curation"
  ),
  makeEntry(
    "हं",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "आह",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "हुं",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "एर्म",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "HotScript Curated",
    "Devanagari transliteration of erm",
    "Original curation"
  ),
  makeEntry(
    "मम्",
    "hi",
    "Devanagari",
    "filled-pause",
    "confirmed",
    "HotScript Curated",
    "Devanagari vocal hum",
    "Original curation"
  ),
  makeEntry("उम्र", "hi", "Devanagari", "filled-pause", "confirmed", "DISCO", DISCO_REF, DISCO_LIC), // Wait: NO! उम्र means age! Removed below.
].filter((e) => e.normalized !== "उम्र");

const MORE_CONFIRMED_ENTRIES: readonly LexiconEntry[] = [
  // Devanagari prolongations from DISCO (non-lexical)
  makeEntry("अअअ", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("उउउ", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("ममम", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("उम्म्म", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("अम्म्म", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry(
    "हम्म्म",
    "hi",
    "Devanagari",
    "prolongation",
    "confirmed",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry("अम्मम", "hi", "Devanagari", "prolongation", "confirmed", "DISCO", DISCO_REF, DISCO_LIC),

  // Romanized Hinglish / English / Shared hesitations
  makeEntry("um", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("umm", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("ummm", "en", "Latin", "prolongation", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("uh", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("uhh", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("uhm", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("uhhh", "en", "Latin", "prolongation", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("hmm", "shared", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("hmmm", "shared", "Latin", "prolongation", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("hm", "shared", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("er", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("erm", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("ah", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("ahh", "en", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry(
    "eh",
    "en",
    "Latin",
    "filled-pause",
    "confirmed",
    "Upstream",
    UPSTREAM_REF,
    "Inherited open-source lexicon"
  ),
  makeEntry(
    "ehh",
    "en",
    "Latin",
    "filled-pause",
    "confirmed",
    "Upstream",
    UPSTREAM_REF,
    "Inherited open-source lexicon"
  ),
  makeEntry(
    "mh",
    "shared",
    "Latin",
    "filled-pause",
    "confirmed",
    "Upstream",
    UPSTREAM_REF,
    "Inherited open-source lexicon"
  ),
  makeEntry(
    "mhh",
    "shared",
    "Latin",
    "filled-pause",
    "confirmed",
    "Upstream",
    UPSTREAM_REF,
    "Inherited open-source lexicon"
  ),
  makeEntry("mm", "shared", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("mmm", "shared", "Latin", "prolongation", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry("mhm", "shared", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),
  makeEntry(
    "mm-hmm",
    "shared",
    "Latin",
    "filled-pause",
    "confirmed",
    "Upstream",
    UPSTREAM_REF,
    "Inherited open-source lexicon"
  ),
  makeEntry("uh-huh", "shared", "Latin", "filled-pause", "confirmed", "erm", ERM_REF, ERM_LIC),

  // European & Chinese inherited baseline hesitations
  ...[
    ["äh", "de", "Latin"],
    ["ähm", "de", "Latin"],
    ["ähhm", "de", "Latin"],
    ["öh", "de", "Latin"],
    ["öhm", "de", "Latin"],
    ["euh", "fr", "Latin"],
    ["euhm", "fr", "Latin"],
    ["euhh", "fr", "Latin"],
    ["euuuh", "fr", "Latin"],
    ["heu", "fr", "Latin"],
    ["heuh", "fr", "Latin"],
    ["beuh", "fr", "Latin"],
    ["pf", "fr", "Latin"],
    ["pff", "fr", "Latin"],
    ["em", "es", "Latin"],
    ["emm", "es", "Latin"],
    ["este", "es", "Latin"],
    ["esteee", "es", "Latin"],
    ["mmmh", "es", "Latin"],
    ["ehhh", "es", "Latin"],
    ["eee", "es", "Latin"],
    ["hã", "pt", "Latin"],
    ["hãhã", "pt", "Latin"],
    ["ahn", "pt", "Latin"],
    ["ahnn", "pt", "Latin"],
    ["ãh", "pt", "Latin"],
    ["ãhh", "pt", "Latin"],
    ["ãhm", "pt", "Latin"],
    ["éh", "pt", "Latin"],
    ["éhh", "pt", "Latin"],
    ["嗯", "zh", "Han"],
    ["嗯嗯", "zh", "Han"],
    ["呃", "zh", "Han"],
    ["额", "zh", "Han"],
    ["唔", "zh", "Han"],
  ].map(([expr, lang, script]) =>
    makeEntry(
      expr,
      lang,
      script as LexiconScript,
      "filled-pause",
      "confirmed",
      "Upstream",
      UPSTREAM_REF,
      "Inherited open-source lexicon"
    )
  ),
];

export const BUILTIN_CONTEXTUAL_LEXICON: readonly LexiconEntry[] = [
  // Hindi Devanagari contextual markers / interjections / pet phrases
  makeEntry(
    "मतलब",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "DISCO / WILDRE",
    DISCO_REF,
    DISCO_LIC
  ),
  makeEntry(
    "यानी",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "अच्छा",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "DISCO / Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "ठीक",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "यार",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "WILDRE / Curated",
    "WILDRE 2024.wildre-1.1 pet phrase taxonomy",
    "Academic citation"
  ),
  makeEntry("हाँ", "hi", "Devanagari", "interjection", "possible", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("हां", "hi", "Devanagari", "interjection", "possible", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry(
    "ना",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "तो",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "WILDRE / Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "देखो",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "सुनो",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "वैसे",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "वो",
    "hi",
    "Devanagari",
    "hesitation-marker",
    "possible",
    "DISCO",
    DISCO_REF,
    DISCO_LIC
  ),
  makeEntry(
    "बस",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry("अरे", "hi", "Devanagari", "interjection", "possible", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry("ओह", "hi", "Devanagari", "interjection", "possible", "DISCO", DISCO_REF, DISCO_LIC),
  makeEntry(
    "ओके",
    "hi",
    "Devanagari",
    "interjection",
    "possible",
    "Research",
    HINDI_PAT_REF,
    RESEARCH_ONLY_NOTE
  ),

  // Romanized Hindi contextual markers (excludes ambiguous English "to" and "na")
  makeEntry(
    "matlab",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi discourse marker",
    "Original curation"
  ),
  makeEntry(
    "yaani",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi discourse marker",
    "Original curation"
  ),
  makeEntry(
    "yani",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi discourse marker",
    "Original curation"
  ),
  makeEntry(
    "accha",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi interjection",
    "Original curation"
  ),
  makeEntry(
    "achha",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi interjection",
    "Original curation"
  ),
  makeEntry(
    "theek",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi interjection",
    "Original curation"
  ),
  makeEntry(
    "thik",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi interjection",
    "Original curation"
  ),
  makeEntry(
    "yaar",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi pet phrase",
    "Original curation"
  ),
  makeEntry(
    "haan",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi affirmation/hesitation",
    "Original curation"
  ),
  makeEntry(
    "toh",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi discourse particle",
    "Original curation"
  ),
  makeEntry(
    "dekho",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi attention cue",
    "Original curation"
  ),
  makeEntry(
    "suno",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi attention cue",
    "Original curation"
  ),
  makeEntry(
    "waise",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi connector",
    "Original curation"
  ),
  makeEntry(
    "wo",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi demonstrative/stall",
    "Original curation"
  ),
  makeEntry(
    "woh",
    "hinglish",
    "Latin",
    "hesitation-marker",
    "possible",
    "HotScript Curated",
    "Romanized Hindi demonstrative/stall",
    "Original curation"
  ),
  makeEntry(
    "bas",
    "hinglish",
    "Latin",
    "interjection",
    "possible",
    "HotScript Curated",
    "Romanized Hindi marker",
    "Original curation"
  ),

  // English contextual markers & bigrams
  makeEntry(
    "actually",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "basically",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "like",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "okay",
    "en",
    "Latin",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "ok",
    "en",
    "Latin",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "right",
    "en",
    "Latin",
    "interjection",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "so",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "well",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "you know",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
  makeEntry(
    "I mean",
    "en",
    "Latin",
    "hesitation-marker",
    "possible",
    "Research",
    HINDI_ASR_REF,
    RESEARCH_ONLY_NOTE
  ),
];

const STARTER_REF = "HotScript starter list (docs plan: more Indian languages)";
const STARTER_NOTE = "Unreviewed: written without a published source; needs native-speaker review";

/**
 * Discourse words for native-script Indian languages. Contextual ("possible")
 * only: they go to review and are never auto-cut, because several also carry
 * meaning (Tamil வந்து works as a topic marker, not only a filler). Pure
 * hesitation sounds in these scripts are matched by pattern in lib/fillers.ts.
 */
const NATIVE_INDIC_CONTEXTUAL_LEXICON: readonly LexiconEntry[] = (
  [
    ["মানে", "bn", "hesitation-marker"],
    ["আসলে", "bn", "hesitation-marker"],
    ["ইয়ে", "bn", "hesitation-marker"],
    ["அதாவது", "ta", "hesitation-marker"],
    ["சரி", "ta", "interjection"],
    ["அப்புறம்", "ta", "hesitation-marker"],
    ["வந்து", "ta", "hesitation-marker"],
    ["అంటే", "te", "hesitation-marker"],
    ["ఏంటంటే", "te", "hesitation-marker"],
    ["అసలు", "te", "hesitation-marker"],
    ["ಅಂದ್ರೆ", "kn", "hesitation-marker"],
    ["ಅಂದರೆ", "kn", "hesitation-marker"],
    ["ಸರಿ", "kn", "interjection"],
    ["അതായത്", "ml", "hesitation-marker"],
    ["പിന്നെ", "ml", "hesitation-marker"],
    ["ഉം", "ml", "interjection"],
    ["એટલે", "gu", "hesitation-marker"],
    ["મતલબ", "gu", "hesitation-marker"],
    ["હં", "gu", "interjection"],
    ["ਮਤਲਬ", "pa", "hesitation-marker"],
    ["ਹਾਂ", "pa", "interjection"],
    ["অৰ্থাৎ", "as", "hesitation-marker"],
    ["হুম", "as", "interjection"],
  ] as Array<[string, string, LinguisticCategory]>
).map(([expr, lang, category]) => ({
  ...makeEntry(
    expr,
    lang,
    "Indic",
    category,
    "possible",
    "HotScript starter",
    STARTER_REF,
    STARTER_NOTE
  ),
  reviewed: false,
}));

/**
 * Romanized (<Lang>ish) starter discourse markers for Indian languages.
 * Two sources, both contextual ("possible") only:
 * - the common colloquial spellings people and ASR write ("vandhu", "mane");
 * - every native-script starter word above, run through the same
 *   transliterator the <Lang>ish modes use, so a transcript that HotScript
 *   romanized itself ("வந்து" -> "vantu") still matches.
 * They live in their own map (ROMAN_INDIC_CONTEXTUAL_MAP), not the shared
 * contextual map, and only match a transcript in that exact <Lang>ish mode:
 * "mane", "sari", "alle" or "ante" are ordinary words in other languages.
 */
const ROMAN_INDIC_COLLOQUIAL: Array<[string, string, LinguisticCategory]> = [
  // Marathish (no native Marathi starter list, so the romanized forms of
  // म्हणजे / बघ are listed here too)
  ["mhanje", "marathish", "hesitation-marker"],
  ["mhanaje", "marathish", "hesitation-marker"],
  ["bagha", "marathish", "hesitation-marker"],
  ["bagh", "marathish", "hesitation-marker"],
  ["khara", "marathish", "interjection"],
  // Telugish
  ["ante", "telugish", "hesitation-marker"],
  ["entante", "telugish", "hesitation-marker"],
  ["mari", "telugish", "hesitation-marker"],
  ["kadha", "telugish", "interjection"],
  ["asalu", "telugish", "hesitation-marker"],
  // Tanglish
  ["vandhu", "tanglish", "hesitation-marker"],
  ["adhavadhu", "tanglish", "hesitation-marker"],
  ["appuram", "tanglish", "hesitation-marker"],
  ["apdiya", "tanglish", "interjection"],
  ["sari", "tanglish", "interjection"],
  // Kannadish
  ["andre", "kannadish", "hesitation-marker"],
  ["andare", "kannadish", "hesitation-marker"],
  ["haudu", "kannadish", "interjection"],
  // Manglish
  ["athayathu", "manglish", "hesitation-marker"],
  ["pinne", "manglish", "hesitation-marker"],
  ["alle", "manglish", "interjection"],
  // Bengalish
  ["mane", "bengalish", "hesitation-marker"],
  ["asole", "bengalish", "hesitation-marker"],
  ["iye", "bengalish", "hesitation-marker"],
  // Gujaratish
  ["etle", "gujaratish", "hesitation-marker"],
  // Punjabish
  ["haanji", "punjabish", "interjection"],
  // Odish
  ["arthat", "odish", "hesitation-marker"],
];

const ROMAN_INDIC_DERIVED: Array<[string, string, LinguisticCategory]> =
  NATIVE_INDIC_CONTEXTUAL_LEXICON.flatMap((e) => {
    const ish = isTranscriptLanguage(e.language) ? indicRomanModeFor(e.language) : undefined;
    if (!ish) return [];
    return [
      [transliterateBrahmicToRoman(e.expression), ish, e.category] as [
        string,
        string,
        LinguisticCategory,
      ],
    ];
  });

const ROMAN_INDIC_CONTEXTUAL_LEXICON: readonly LexiconEntry[] = (() => {
  const seen = new Set<string>();
  const out: LexiconEntry[] = [];
  for (const [expr, lang, category] of [...ROMAN_INDIC_COLLOQUIAL, ...ROMAN_INDIC_DERIVED]) {
    const entry = {
      ...makeEntry(
        expr,
        lang,
        "Latin",
        category,
        "possible",
        "HotScript starter",
        STARTER_REF,
        STARTER_NOTE
      ),
      reviewed: false,
    };
    const key = `${lang}:${entry.normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
})();

export const BUILTIN_LEXICON: readonly LexiconEntry[] = [
  ...BUILTIN_CONFIRMED_LEXICON,
  ...MORE_CONFIRMED_ENTRIES,
  ...BUILTIN_CONTEXTUAL_LEXICON,
  ...NATIVE_INDIC_CONTEXTUAL_LEXICON,
  ...ROMAN_INDIC_CONTEXTUAL_LEXICON,
];

export const BUILTIN_CONFIRMED_SET = new Set<string>(
  [...BUILTIN_CONFIRMED_LEXICON, ...MORE_CONFIRMED_ENTRIES].map((e) => e.normalized)
);

export const BUILTIN_CONTEXTUAL_SINGLE_MAP: Record<string, LexiconEntry> = Object.fromEntries(
  [...BUILTIN_CONTEXTUAL_LEXICON, ...NATIVE_INDIC_CONTEXTUAL_LEXICON]
    .filter((e) => !e.normalized.includes(" "))
    .map((e) => [e.normalized, e])
);

/** Romanized <Lang>ish markers by normalized form; one word can belong to several languages. */
export const ROMAN_INDIC_CONTEXTUAL_MAP: Readonly<Record<string, readonly LexiconEntry[]>> =
  ROMAN_INDIC_CONTEXTUAL_LEXICON.reduce<Record<string, LexiconEntry[]>>((map, e) => {
    (map[e.normalized] ??= []).push(e);
    return map;
  }, {});

/** The <Lang>ish starter entry for `normalized` in exactly `language`, if any. */
export function romanIndicContextualEntry(
  normalized: string,
  language: string
): LexiconEntry | undefined {
  return ROMAN_INDIC_CONTEXTUAL_MAP[normalized]?.find((e) => e.language === language);
}

export const BUILTIN_CONTEXTUAL_BIGRAM_MAP: Record<string, LexiconEntry> = Object.fromEntries(
  BUILTIN_CONTEXTUAL_LEXICON.filter((e) => e.normalized.includes(" ")).map((e) => [e.normalized, e])
);
