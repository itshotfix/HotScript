import type { IndicScript } from "./indicScripts";

export type TranscriptLanguage =
  | "hinglish"
  | "hi"
  | "mr"
  | "en"
  | "ur"
  | "auto"
  | "es"
  | "fr"
  | "de"
  | "pt"
  | "zh"
  | "sv"
  // Indian languages in their own (non-Devanagari) scripts (Beta). The local
  // runtime decodes them with IndicConformer, falling back to Whisper.
  | "bn"
  | "ta"
  | "te"
  | "kn"
  | "ml"
  | "gu"
  | "pa"
  | "as"
  // Odia: Whisper has no Odia, so it decodes only with the Indian-language
  // engine (IndicConformer) on the local Python runtime.
  | "or"
  // Romanized Indian + English (<Lang>ish) modes: decoded in native script
  // first, then transliterated to Roman with English loanwords preserved.
  | "marathish"
  | "bengalish"
  | "tanglish"
  | "telugish"
  | "kannadish"
  | "manglish"
  | "gujaratish"
  | "punjabish"
  | "odish";

export type ScriptPolicy =
  | "hinglish"
  | "devanagari"
  | "urdu"
  | "latin"
  | "cjk"
  | "indic-native"
  | "indic-roman"
  | "auto";

export interface TranscriptLanguageInfo {
  label: string;
  nativeLabel: string;
  shortLabel: string;
  /**
   * Script sample shown in the language's tile (never an emoji or a flag:
   * a language is not a country). Empty for auto-detect, which draws a globe.
   */
  glyph: string;
  /** Short uppercase code shown in the model selector trigger. */
  code: string;
  /** Short guidance shown in the import language picker. */
  description: string;
  /** Underlying Whisper ISO-639-1 language code, or null for auto-detection. */
  whisperLanguage: string | null;
  /** Script normalization policy applied after word alignment. */
  scriptPolicy: ScriptPolicy;
  /** Whether mixed-script code-switching is expected. */
  supportsCodeSwitching: boolean;
  /** Where the language is listed: Indian languages lead, the rest are
   *  "International languages", and auto-detect stands apart. */
  group: "indian" | "international" | "detect";
  /** Native script for Indian languages written outside Devanagari/Urdu. */
  script?: IndicScript;
  /** Shown as Beta: word lists are unreviewed starters. */
  beta?: boolean;
  /** Only the local Indian-language engine can transcribe it (no Whisper fallback). */
  indicEngineOnly?: boolean;
}

const LANGUAGE_STORAGE_KEY = "hotscript.transcript-language";

export const DEFAULT_TRANSCRIPT_LANGUAGE: TranscriptLanguage = "hinglish";

export const TRANSCRIPT_LANGUAGES: Record<
  TranscriptLanguage,
  TranscriptLanguageInfo
> = {
  hinglish: {
    label: "Hinglish (Hindi + English)",
    nativeLabel: "Hinglish (हिन्दी + English)",
    shortLabel: "Hinglish",
    glyph: "Aa अ",
    code: "HI+EN",
    description:
      "Hindi in Devanagari, English words and technical terms kept in Latin script.",
    whisperLanguage: "hi",
    scriptPolicy: "hinglish",
    supportsCodeSwitching: true,
    group: "indian",
  },
  hi: {
    label: "Hindi",
    nativeLabel: "हिन्दी (Hindi)",
    shortLabel: "Hindi",
    glyph: "हि",
    code: "HI",
    description:
      "Hindi speech in Devanagari script with spoken English brand names preserved.",
    whisperLanguage: "hi",
    scriptPolicy: "devanagari",
    supportsCodeSwitching: true,
    group: "indian",
  },
  mr: {
    label: "Marathi",
    nativeLabel: "मराठी (Marathi)",
    shortLabel: "Marathi",
    glyph: "म",
    code: "MR",
    description: "Marathi speech in Devanagari script.",
    whisperLanguage: "mr",
    scriptPolicy: "devanagari",
    supportsCodeSwitching: true,
    group: "indian",
  },
  en: {
    label: "English",
    nativeLabel: "English",
    shortLabel: "English",
    glyph: "Aa",
    code: "EN",
    description: "English speech transcribed in Latin script without translation.",
    whisperLanguage: "en",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  ur: {
    label: "Urdu",
    nativeLabel: "اردو (Urdu)",
    shortLabel: "Urdu",
    glyph: "ا",
    code: "UR",
    description: "Urdu speech in Urdu (Perso-Arabic) script.",
    whisperLanguage: "ur",
    scriptPolicy: "urdu",
    supportsCodeSwitching: true,
    group: "indian",
  },
  bn: {
    label: "Bengali",
    nativeLabel: "বাংলা (Bengali)",
    shortLabel: "Bengali",
    glyph: "বা",
    code: "BN",
    description: "Bengali speech in Bengali script (Beta).",
    whisperLanguage: "bn",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Bengali",
    beta: true,
  },
  ta: {
    label: "Tamil",
    nativeLabel: "தமிழ் (Tamil)",
    shortLabel: "Tamil",
    glyph: "த",
    code: "TA",
    description: "Tamil speech in Tamil script (Beta).",
    whisperLanguage: "ta",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Tamil",
    beta: true,
  },
  te: {
    label: "Telugu",
    nativeLabel: "తెలుగు (Telugu)",
    shortLabel: "Telugu",
    glyph: "తె",
    code: "TE",
    description: "Telugu speech in Telugu script (Beta).",
    whisperLanguage: "te",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Telugu",
    beta: true,
  },
  kn: {
    label: "Kannada",
    nativeLabel: "ಕನ್ನಡ (Kannada)",
    shortLabel: "Kannada",
    glyph: "ಕ",
    code: "KN",
    description: "Kannada speech in Kannada script (Beta).",
    whisperLanguage: "kn",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Kannada",
    beta: true,
  },
  ml: {
    label: "Malayalam",
    nativeLabel: "മലയാളം (Malayalam)",
    shortLabel: "Malayalam",
    glyph: "മ",
    code: "ML",
    description: "Malayalam speech in Malayalam script (Beta).",
    whisperLanguage: "ml",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Malayalam",
    beta: true,
  },
  gu: {
    label: "Gujarati",
    nativeLabel: "ગુજરાતી (Gujarati)",
    shortLabel: "Gujarati",
    glyph: "ગુ",
    code: "GU",
    description: "Gujarati speech in Gujarati script (Beta).",
    whisperLanguage: "gu",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Gujarati",
    beta: true,
  },
  pa: {
    label: "Punjabi",
    nativeLabel: "ਪੰਜਾਬੀ (Punjabi)",
    shortLabel: "Punjabi",
    glyph: "ਪੰ",
    code: "PA",
    description: "Punjabi speech in Gurmukhi script (Beta).",
    whisperLanguage: "pa",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Gurmukhi",
    beta: true,
  },
  as: {
    label: "Assamese",
    nativeLabel: "অসমীয়া (Assamese)",
    shortLabel: "Assamese",
    glyph: "অ",
    code: "AS",
    description: "Assamese speech in Assamese (Bengali-Assamese) script (Beta).",
    whisperLanguage: "as",
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Bengali",
    beta: true,
  },
  or: {
    label: "Odia",
    nativeLabel: "ଓଡ଼ିଆ (Odia)",
    shortLabel: "Odia",
    glyph: "ଓ",
    code: "OR",
    description: "Odia speech in Odia script (Beta). Needs the local transcription engine.",
    whisperLanguage: null,
    scriptPolicy: "indic-native",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Odia",
    beta: true,
    indicEngineOnly: true,
  },
  marathish: {
    label: "Marathish (Marathi + English)",
    nativeLabel: "Marathish (मराठी + English)",
    shortLabel: "Marathish",
    glyph: "Aa म",
    code: "MR+EN",
    description: "Marathi in Roman letters with English words preserved (Beta).",
    whisperLanguage: "mr",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Devanagari",
    beta: true,
  },
  bengalish: {
    label: "Bengalish (Bengali + English)",
    nativeLabel: "Bengalish (বাংলা + English)",
    shortLabel: "Bengalish",
    glyph: "Aa বা",
    code: "BN+EN",
    description: "Bengali in Roman letters with English words preserved (Beta).",
    whisperLanguage: "bn",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Bengali",
    beta: true,
  },
  tanglish: {
    label: "Tanglish (Tamil + English)",
    nativeLabel: "Tanglish (தமிழ் + English)",
    shortLabel: "Tanglish",
    glyph: "Aa த",
    code: "TA+EN",
    description: "Tamil in Roman letters with English words preserved (Beta).",
    whisperLanguage: "ta",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Tamil",
    beta: true,
  },
  telugish: {
    label: "Telugish (Telugu + English)",
    nativeLabel: "Telugish (తెలుగు + English)",
    shortLabel: "Telugish",
    glyph: "Aa తె",
    code: "TE+EN",
    description: "Telugu in Roman letters with English words preserved (Beta).",
    whisperLanguage: "te",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Telugu",
    beta: true,
  },
  kannadish: {
    label: "Kannadish (Kannada + English)",
    nativeLabel: "Kannadish (ಕನ್ನಡ + English)",
    shortLabel: "Kannadish",
    glyph: "Aa ಕ",
    code: "KN+EN",
    description: "Kannada in Roman letters with English words preserved (Beta).",
    whisperLanguage: "kn",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Kannada",
    beta: true,
  },
  manglish: {
    label: "Manglish (Malayalam + English)",
    nativeLabel: "Manglish (മലയാളം + English)",
    shortLabel: "Manglish",
    glyph: "Aa മ",
    code: "ML+EN",
    description: "Malayalam in Roman letters with English words preserved (Beta).",
    whisperLanguage: "ml",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Malayalam",
    beta: true,
  },
  gujaratish: {
    label: "Gujaratish (Gujarati + English)",
    nativeLabel: "Gujaratish (ગુજરાતી + English)",
    shortLabel: "Gujaratish",
    glyph: "Aa ગુ",
    code: "GU+EN",
    description: "Gujarati in Roman letters with English words preserved (Beta).",
    whisperLanguage: "gu",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Gujarati",
    beta: true,
  },
  punjabish: {
    label: "Punjabish (Punjabi + English)",
    nativeLabel: "Punjabish (ਪੰਜਾਬੀ + English)",
    shortLabel: "Punjabish",
    glyph: "Aa ਪੰ",
    code: "PA+EN",
    description: "Punjabi in Roman letters with English words preserved (Beta).",
    whisperLanguage: "pa",
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Gurmukhi",
    beta: true,
  },
  odish: {
    label: "Odish (Odia + English)",
    nativeLabel: "Odish (ଓଡ଼ିଆ + English)",
    shortLabel: "Odish",
    glyph: "Aa ଓ",
    code: "OR+EN",
    description: "Odia in Roman letters with English words preserved (Beta). Needs the local transcription engine.",
    whisperLanguage: null,
    scriptPolicy: "indic-roman",
    supportsCodeSwitching: true,
    group: "indian",
    script: "Odia",
    beta: true,
    indicEngineOnly: true,
  },
  auto: {
    label: "Auto Detect",
    nativeLabel: "Auto Detect",
    shortLabel: "Auto",
    glyph: "",
    code: "AUTO",
    description:
      "Detect spoken language per speech segment without translating speech.",
    whisperLanguage: null,
    scriptPolicy: "auto",
    supportsCodeSwitching: true,
    group: "detect",
  },
  es: {
    label: "Spanish",
    nativeLabel: "Español",
    shortLabel: "Español",
    glyph: "Ñ",
    code: "ES",
    description: "Spanish speech in Latin script.",
    whisperLanguage: "es",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  fr: {
    label: "French",
    nativeLabel: "Français",
    shortLabel: "Français",
    glyph: "Ç",
    code: "FR",
    description: "French speech in Latin script.",
    whisperLanguage: "fr",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  de: {
    label: "German",
    nativeLabel: "Deutsch",
    shortLabel: "Deutsch",
    glyph: "ß",
    code: "DE",
    description: "German speech in Latin script.",
    whisperLanguage: "de",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  pt: {
    label: "Portuguese",
    nativeLabel: "Português",
    shortLabel: "Português",
    glyph: "Ã",
    code: "PT",
    description: "Portuguese speech in Latin script.",
    whisperLanguage: "pt",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  sv: {
    label: "Swedish",
    nativeLabel: "Svenska",
    shortLabel: "Svenska",
    glyph: "Å",
    code: "SV",
    description: "Swedish speech in Latin script.",
    whisperLanguage: "sv",
    scriptPolicy: "latin",
    supportsCodeSwitching: false,
    group: "international",
  },
  zh: {
    label: "Chinese",
    nativeLabel: "中文",
    shortLabel: "中文",
    glyph: "中",
    code: "ZH",
    description: "Chinese speech in Han script.",
    whisperLanguage: "zh",
    scriptPolicy: "cjk",
    supportsCodeSwitching: false,
    group: "international",
  },
};

/** Indian languages, listed first everywhere a spoken language is chosen. */
export const INDIAN_TRANSCRIPT_LANGUAGE_ORDER: TranscriptLanguage[] = [
  "hinglish",
  "hi",
  "marathish",
  "mr",
  "ur",
  "telugish",
  "te",
  "tanglish",
  "ta",
  "kannadish",
  "kn",
  "manglish",
  "ml",
  "bengalish",
  "bn",
  "gujaratish",
  "gu",
  "punjabish",
  "pa",
  "as",
  "odish",
  "or",
];

const INDIC_ROMAN_BASE_LANGUAGE: Partial<Record<TranscriptLanguage, TranscriptLanguage>> = {
  marathish: "mr",
  bengalish: "bn",
  tanglish: "ta",
  telugish: "te",
  kannadish: "kn",
  manglish: "ml",
  gujaratish: "gu",
  punjabish: "pa",
  odish: "or",
};

/**
 * Underlying base language code passed to ASR backends (`whisperx_transcribe.py`,
 * `indic_engine.py`, `whisper.cpp`). Keeps `"hinglish"` intact for its custom
 * WhisperX prompt while mapping `<lang>ish` modes to their native ISO code.
 */
export function resolveAsrLanguageMode(
  language: TranscriptLanguage
): TranscriptLanguage {
  return INDIC_ROMAN_BASE_LANGUAGE[language] ?? language;
}

/** The `<Lang>ish` mode written over a native base language (`"ta"` -> `"tanglish"`), if any. */
export function indicRomanModeFor(
  base: TranscriptLanguage
): TranscriptLanguage | undefined {
  for (const [ish, b] of Object.entries(INDIC_ROMAN_BASE_LANGUAGE)) {
    if (b === base) return ish as TranscriptLanguage;
  }
  return undefined;
}

/** True when `language` outputs Romanized Indian script + English (`<Lang>ish`). */
export function isIndicRomanLanguage(language: TranscriptLanguage): boolean {
  return TRANSCRIPT_LANGUAGES[language].scriptPolicy === "indic-roman";
}

/** Everything else, grouped under "International languages". */
export const INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER: TranscriptLanguage[] = [
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "zh",
  "sv",
];

export const TRANSCRIPT_LANGUAGE_ORDER: TranscriptLanguage[] = [
  ...INDIAN_TRANSCRIPT_LANGUAGE_ORDER,
  ...INTERNATIONAL_TRANSCRIPT_LANGUAGE_ORDER,
  "auto",
];

export function isTranscriptLanguage(
  value: unknown
): value is TranscriptLanguage {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(TRANSCRIPT_LANGUAGES, value)
  );
}

/** True when only the local Indian-language engine can transcribe this language. */
export function requiresIndicEngine(language: TranscriptLanguage): boolean {
  return TRANSCRIPT_LANGUAGES[language].indicEngineOnly === true;
}

/** Shown when a language that needs the local Indian-language engine is sent elsewhere. */
export function INDIC_ENGINE_ONLY_MESSAGE(label: string): string {
  return `${label} can only be transcribed with HotScript's local transcription engine (WhisperX Large-v3). Select it in the model menu and try again.`;
}

/** Map a UI language mode to the Whisper decoder language (undefined = auto). */
export function resolveWhisperLanguage(
  language: TranscriptLanguage
): string | undefined {
  return TRANSCRIPT_LANGUAGES[language].whisperLanguage ?? undefined;
}

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function browserStorage(): StorageLike | null {
  const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
  return candidate ?? null;
}

/** Read the last-selected transcript language from localStorage. */
export function loadTranscriptLanguagePreference(): TranscriptLanguage {
  const storage = browserStorage();
  if (!storage) return DEFAULT_TRANSCRIPT_LANGUAGE;
  try {
    const raw = storage.getItem(LANGUAGE_STORAGE_KEY);
    if (isTranscriptLanguage(raw)) return raw;
  } catch {
    // private mode / disabled storage
  }
  return DEFAULT_TRANSCRIPT_LANGUAGE;
}

/** Persist the selected transcript language for the next visit. */
export function saveTranscriptLanguagePreference(language: TranscriptLanguage) {
  const storage = browserStorage();
  if (!storage) return;
  try {
    storage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // private mode / disabled storage
  }
}
