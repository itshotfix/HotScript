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
  | "sv";

export type ScriptPolicy =
  | "hinglish"
  | "devanagari"
  | "urdu"
  | "latin"
  | "cjk"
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
  "mr",
  "ur",
];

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
