/**
 * Local persistent Personal Filler Dictionary & Click-to-Teach rules.
 *
 * Stored purely locally (`localStorage` under `hotscript.customFillers.v1` for
 * global/language-scoped entries, plus project-scoped rules inside the active
 * project store & IndexedDB record). Nothing leaves the device unless the
 * person presses Share in the dictionary (see lib/fillerContribution.ts), which
 * sends only the word, its language, script and category.
 */

import { resolveAsrLanguageMode, type TranscriptLanguage } from "./languages";
import { normalizeFillerToken, type LinguisticCategory } from "./lexicon";

export type CustomFillerLanguage =
  | "hinglish"
  | "hi"
  | "marathish"
  | "mr"
  | "en"
  | "ur"
  | "tanglish"
  | "ta"
  | "telugish"
  | "te"
  | "bengalish"
  | "bn"
  | "gujaratish"
  | "gu"
  | "kannadish"
  | "kn"
  | "manglish"
  | "ml"
  | "punjabish"
  | "pa"
  | "as"
  | "odish"
  | "or"
  | "other";

export type FillerMatchScope = "project" | CustomFillerLanguage | "any";

export type CustomFillerScript =
  | "Devanagari"
  | "Latin"
  | "Urdu"
  | "Mixed"
  | "Other";

export interface CustomFillerEntry {
  id: string;
  expression: string;
  normalized: string;
  language: CustomFillerLanguage;
  script: CustomFillerScript;
  kind: "word" | "phrase";
  category: LinguisticCategory;
  scope: FillerMatchScope;
  source: "user" | "learned";
  createdAt: string;
  note?: string;
  enabled: boolean;
}

export const CUSTOM_FILLER_LANGUAGES: Array<{
  value: CustomFillerLanguage;
  label: string;
}> = [
  { value: "hinglish", label: "Hinglish" },
  { value: "hi", label: "Hindi (हिन्दी)" },
  { value: "marathish", label: "Marathish" },
  { value: "mr", label: "Marathi (मराठी)" },
  { value: "en", label: "English" },
  { value: "ur", label: "Urdu (اردو)" },
  { value: "telugish", label: "Telugish" },
  { value: "te", label: "Telugu (తెలుగు)" },
  { value: "tanglish", label: "Tanglish" },
  { value: "ta", label: "Tamil (தமிழ்)" },
  { value: "kannadish", label: "Kannadish" },
  { value: "kn", label: "Kannada (ಕನ್ನಡ)" },
  { value: "manglish", label: "Manglish" },
  { value: "ml", label: "Malayalam (മലയാളം)" },
  { value: "bengalish", label: "Bengalish" },
  { value: "bn", label: "Bengali (বাংলা)" },
  { value: "gujaratish", label: "Gujaratish" },
  { value: "gu", label: "Gujarati (ગુજરાતી)" },
  { value: "punjabish", label: "Punjabish" },
  { value: "pa", label: "Punjabi (ਪੰਜਾਬੀ)" },
  { value: "as", label: "Assamese (অসমীয়া)" },
  { value: "odish", label: "Odish" },
  { value: "or", label: "Odia (ଓଡ଼ିଆ)" },
  { value: "other", label: "Other language" },
];

const STORAGE_KEY = "hotscript.customFillers.v1";

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/;
const LATIN_CHAR_RE = /[A-Za-z]/;
const URDU_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function detectExpressionScript(expression: string): CustomFillerScript {
  const hasDeva = DEVANAGARI_CHAR_RE.test(expression);
  const hasLatin = LATIN_CHAR_RE.test(expression);
  const hasUrdu = URDU_CHAR_RE.test(expression);
  const scriptCount = Number(hasDeva) + Number(hasLatin) + Number(hasUrdu);
  if (scriptCount > 1) return "Mixed";
  if (hasDeva) return "Devanagari";
  if (hasLatin) return "Latin";
  if (hasUrdu) return "Urdu";
  return "Other";
}

export function normalizeCustomExpression(expression: string): {
  normalized: string;
  tokens: string[];
  kind: "word" | "phrase";
} {
  const tokens = expression
    .trim()
    .split(/\s+/)
    .map((t) => normalizeFillerToken(t))
    .filter(Boolean);
  return {
    normalized: tokens.join(" "),
    tokens,
    kind: tokens.length > 1 ? "phrase" : "word",
  };
}

/**
 * Map the active transcript language directly to its custom filler rule language.
 * Returns `null` when the transcript language is `"auto"` (unknown) so the UI
 * can ask the user to choose rather than silently guessing.
 */
/** Transcript languages that have their own personal-dictionary scope. */
const SCOPED_TRANSCRIPT_LANGUAGES: ReadonlySet<TranscriptLanguage> = new Set<TranscriptLanguage>([
  "hinglish", "hi", "marathish", "mr", "en", "ur",
  "bengalish", "bn", "tanglish", "ta", "telugish", "te",
  "kannadish", "kn", "manglish", "ml", "gujaratish", "gu",
  "punjabish", "pa", "as", "odish", "or",
]);

function scopedLanguage(lang: TranscriptLanguage): CustomFillerLanguage | null {
  return SCOPED_TRANSCRIPT_LANGUAGES.has(lang) ? (lang as CustomFillerLanguage) : null;
}

export function customFillerLanguageForTranscript(
  lang: TranscriptLanguage
): CustomFillerLanguage | null {
  const scoped = scopedLanguage(lang);
  if (scoped) return scoped;
  if (lang === "auto") return null;
  return "other";
}

export function defaultLearnScopeForLanguage(
  lang: TranscriptLanguage
): FillerMatchScope {
  return scopedLanguage(lang) ?? "project";
}

export function scopeMatchesTranscriptLanguage(
  scope: FillerMatchScope,
  transcriptLanguage: TranscriptLanguage
): boolean {
  if (scope === "any") return true;
  if (scope === "project") return true;
  if (transcriptLanguage === "auto") {
    return (
      scope === "hinglish" ||
      scope === "hi" ||
      scope === "mr" ||
      scope === "en" ||
      scope === "ur"
    );
  }
  if (scope === transcriptLanguage) return true;
  if (scope !== "other" && SCOPED_TRANSCRIPT_LANGUAGES.has(scope as TranscriptLanguage)) {
    return (
      resolveAsrLanguageMode(scope as TranscriptLanguage) ===
      resolveAsrLanguageMode(transcriptLanguage)
    );
  }
  return false;
}

/** Strict script compatibility check so English `"to"` never matches Devanagari etc. */
export function tokenMatchesEntryScript(
  token: string,
  entryScript: CustomFillerScript
): boolean {
  if (entryScript === "Other" || entryScript === "Mixed") return true;
  const tokScript = detectExpressionScript(token);
  if (tokScript === "Other") return true;
  if (tokScript === "Mixed") return true;
  return tokScript === entryScript;
}

// ---------------------------------------------------------------------------
// Local persistence + change listeners + normalized cache
// ---------------------------------------------------------------------------

let cache: CustomFillerEntry[] | null = null;
let cacheVersion = 0;
const listeners = new Set<() => void>();

function notifyListeners() {
  cacheVersion++;
  for (const fn of listeners) fn();
}

export function getCustomFillersVersion(): number {
  return cacheVersion;
}

export function subscribeCustomFillers(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function getStorage(): StorageLike | null {
  const g = globalThis as {
    window?: { localStorage?: StorageLike };
    localStorage?: StorageLike;
  };
  return g.window?.localStorage ?? g.localStorage ?? null;
}

function readFromStorage(): CustomFillerEntry[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomFillerEntry =>
        !!item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.expression === "string" &&
        typeof item.normalized === "string" &&
        item.normalized.length > 0
    );
  } catch {
    return [];
  }
}

function writeToStorage(entries: CustomFillerEntry[]) {
  cache = entries;
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage quota errors cleanly.
    }
  }
  notifyListeners();
}

export function loadCustomFillers(): CustomFillerEntry[] {
  const storage = getStorage();
  if (!storage) return cache ?? [];
  if (cache === null) {
    cache = readFromStorage();
  }
  return cache;
}

export function resetCustomFillersForTest(entries: CustomFillerEntry[] = []) {
  cache = entries;
  const storage = getStorage();
  if (storage) {
    try {
      if (entries.length === 0) storage.removeItem(STORAGE_KEY);
      else storage.setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // ignore
    }
  }
  notifyListeners();
}

export function createCustomFillerEntry(input: {
  expression: string;
  language?: CustomFillerLanguage;
  scope?: FillerMatchScope;
  category?: LinguisticCategory;
  source?: "user" | "learned";
  note?: string;
  enabled?: boolean;
}): CustomFillerEntry {
  const trimmed = input.expression.trim();
  const { normalized, kind } = normalizeCustomExpression(trimmed);
  if (!normalized) {
    throw new Error("Filler expression cannot be empty.");
  }
  const script = detectExpressionScript(trimmed);
  const language: CustomFillerLanguage =
    input.language ?? (script === "Devanagari" ? "hi" : "hinglish");
  const scope: FillerMatchScope = input.scope ?? language;

  return {
    id:
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `cf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    expression: trimmed,
    normalized,
    language,
    script,
    kind,
    category: input.category ?? "filled-pause",
    scope,
    source: input.source ?? "user",
    createdAt: new Date().toISOString(),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    enabled: input.enabled !== false,
  };
}

export function addCustomFillerWithStatus(input: {
  expression: string;
  language?: CustomFillerLanguage;
  scope?: FillerMatchScope;
  category?: LinguisticCategory;
  source?: "user" | "learned";
  note?: string;
}): { entry: CustomFillerEntry; created: boolean } {
  const existing = loadCustomFillers();
  const next = createCustomFillerEntry(input);
  const duplicate = existing.find(
    (e) =>
      e.normalized === next.normalized &&
      e.scope === next.scope &&
      e.language === next.language
  );
  if (duplicate) {
    const nextNote = input.note?.trim();
    const patch: Partial<CustomFillerEntry> = {};
    if (!duplicate.enabled) patch.enabled = true;
    if (nextNote && nextNote !== duplicate.note) patch.note = nextNote;
    if (Object.keys(patch).length > 0) {
      return {
        entry: updateCustomFiller(duplicate.id, patch) ?? { ...duplicate, ...patch },
        created: false,
      };
    }
    return { entry: duplicate, created: false };
  }
  writeToStorage([next, ...existing]);
  return { entry: next, created: true };
}

export function addCustomFiller(input: {
  expression: string;
  language?: CustomFillerLanguage;
  scope?: FillerMatchScope;
  category?: LinguisticCategory;
  source?: "user" | "learned";
  note?: string;
}): CustomFillerEntry {
  return addCustomFillerWithStatus(input).entry;
}

export function restoreCustomFillerEntry(entry: CustomFillerEntry): void {
  const existing = loadCustomFillers();
  if (existing.some((e) => e.id === entry.id)) return;
  writeToStorage([entry, ...existing]);
}

export function updateCustomFiller(
  id: string,
  patch: Partial<
    Pick<
      CustomFillerEntry,
      "expression" | "language" | "scope" | "category" | "note" | "enabled"
    >
  >
): CustomFillerEntry | null {
  const existing = loadCustomFillers();
  let updated: CustomFillerEntry | null = null;
  const nextList = existing.map((entry) => {
    if (entry.id !== id) return entry;
    const expr =
      patch.expression !== undefined ? patch.expression.trim() : entry.expression;
    const { normalized, kind } = normalizeCustomExpression(expr);
    if (!normalized) return entry;
    updated = {
      ...entry,
      ...patch,
      expression: expr,
      normalized,
      kind,
      script: detectExpressionScript(expr),
    };
    return updated;
  });
  if (updated) writeToStorage(nextList);
  return updated;
}

export function removeCustomFiller(id: string): boolean {
  const existing = loadCustomFillers();
  const next = existing.filter((e) => e.id !== id);
  if (next.length === existing.length) return false;
  writeToStorage(next);
  return true;
}

export function formatCustomFillerLanguageLabel(
  language: CustomFillerLanguage
): string {
  switch (language) {
    case "hinglish":
      return "Hinglish";
    case "hi":
      return "Hindi";
    case "mr":
      return "Marathi";
    case "en":
      return "English";
    case "ur":
      return "Urdu";
    default: {
      const found = CUSTOM_FILLER_LANGUAGES.find((l) => l.value === language);
      return found ? found.label : language;
    }
  }
}

export function formatScopeLabel(scope: FillerMatchScope): string {
  if (scope === "project") return "This project only";
  if (scope === "any") return "Any supported language";
  if (scope === "hinglish") return "All future Hinglish";
  if (scope === "hi") return "All future Hindi";
  if (scope === "mr") return "All future Marathi";
  if (scope === "en") return "All future English";
  if (scope === "ur") return "All future Urdu";
  const found = CUSTOM_FILLER_LANGUAGES.find((l) => l.value === scope);
  return found ? `All ${found.label}` : scope;
}
