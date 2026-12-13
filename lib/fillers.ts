/**
 * Multi-Pass Hinglish & Multilingual Filler Intelligence Engine.
 *
 * Strictly exposes two user-facing categories:
 * - "confirmed": High-confidence built-in hesitations + active Personal / Project learned fillers.
 * - "possible": Contextual markers, repetitions, false starts, prolongations,
 *   untranscribed acoustic speech gaps, and optional local AI suggestions.
 *
 * All six detection passes are pure, deterministic, cached per-reference, and
 * protect meaningful Hindi/Hinglish/English words unless explicitly taught by
 * the user within a chosen language/project scope.
 */

import {
  loadCustomFillers,
  normalizeCustomExpression,
  scopeMatchesTranscriptLanguage,
  tokenMatchesEntryScript,
  type CustomFillerEntry,
} from "./customFillers";
import {
  isDisfluencyPlaceholder,
  type UntranscribedSpeechCandidate,
} from "./disfluencies";
import { brahmicToDevanagari, NON_DEVANAGARI_INDIC_RE } from "./indicScripts";
import type { TranscriptLanguage } from "./languages";
import {
  BUILTIN_CONFIRMED_SET,
  BUILTIN_CONTEXTUAL_BIGRAM_MAP,
  BUILTIN_CONTEXTUAL_SINGLE_MAP,
  romanIndicContextualEntry,
  HINDI_LEXICAL_REDUPLICATIONS,
  PROTECTED_HINDI_WORDS,
  normalizeFillerToken,
  normalizeTokenPreservingDash,
} from "./lexicon";
import type { LocalAiProposal } from "./localAiFillers";
import { isTextualProlongation, type ProlongationCandidate } from "./prolongations";
import type { RemovedFillerRecord, TimeRange, Word } from "./types";

export type { RemovedFillerRecord } from "./types";

export { normalizeFillerToken } from "./lexicon";

export type FillerCategory = "confirmed" | "possible";

export type CandidateSource =
  | "builtin"
  | "custom"
  | "contextual"
  | "acoustic-gap"
  | "repetition"
  | "false-start"
  | "prolongation"
  | "local-ai";

export interface FillerCandidate {
  id: string;
  category: FillerCategory;
  source: CandidateSource;
  wordIds: number[];
  start: number;
  end: number;
  text: string;
  contextBefore: string;
  contextAfter: string;
  language?: string;
  reason: string;
  confidence: number;
  status: "active" | "removed" | "kept";
  learned: boolean;
}

/** Backward-compatible type alias kept for existing callers/tests. */
export type FillerReviewCategory = "contextual-marker" | "untranscribed-speech";

export interface FillerReviewCandidate {
  key: string;
  category: FillerReviewCategory;
  wordIds: number[];
  text: string;
  start: number;
  end: number;
  contextBefore: string;
  contextAfter: string;
  reason: string;
}

/**
 * Elongated high-confidence hesitation patterns (never matches real Hindi
 * words like "हम" [we], "हूँ" [am], or English "to").
 */
const HESITATION_PATTERNS: readonly RegExp[] = [
  // Roman elongated hesitations: ummmm, uhhhh, uhmmm, hmmmm, ermmm, mmmm, aaah
  /^(?:u+m+h*|u+h+m*|h+m+|e+r+m*|m{2,}h*|a{2,}h+)$/u,
  // Devanagari elongated hesitations: उम्म, उम्म्म, उहह, अहह, हम्म, हम्म्म, अमम, अअअ, उउउ
  /^(?:उम(?:्+|(?:्?म)+्*)|अम(?:्+|(?:्?म)+्*)|उ+ह+्*ं*|अ+ह+्*|हम(?:्+|(?:्?म)+्*)|ह्+म+्*|अ{2,}|उ{2,}|म{2,}|आ+ह+्*)$/u,
];

// Hyphenated / em-dash self-repetition inside a single token: मैं-मैं, वो-वो, ये-ये, जी-जी, नहीं-नहीं
const HYPHENATED_REPETITION_RE = /^([\p{L}\p{M}]+)(?:[\-—–]\1)+$/u;
// Trailing incomplete dash signaling a false start: जा—, कर—, बिल्-, अच्-
const FALSE_START_DASH_RE = /^[\p{L}\p{M}]{1,8}[\-—–]+$/u;

/**
 * Hums in other Indian scripts once folded onto Devanagari: Tamil ம்ம் / ம்,
 * Telugu హ్మ్, Bengali উম্ম … → म्म्, म्, ह्म्, उम्म. Only bare nasal hums and
 * the Hindi hesitation shapes above count; lexical words never fold into these.
 */
const NATIVE_INDIC_HUM_RE = /^(?:ह्?)?म्(?:म्?)*$/u;

/** Match only unambiguous built-in vocal hesitations (Pass 1). */
export function isBuiltinConfirmedFiller(text: string): boolean {
  if (isDisfluencyPlaceholder(text)) return true;
  const norm = normalizeFillerToken(text);
  if (!norm || PROTECTED_HINDI_WORDS.has(norm)) return false;
  if (BUILTIN_CONFIRMED_SET.has(norm)) return true;
  if (HESITATION_PATTERNS.some((re) => re.test(norm))) return true;
  if (NON_DEVANAGARI_INDIC_RE.test(norm)) {
    const folded = brahmicToDevanagari(norm);
    return (
      NATIVE_INDIC_HUM_RE.test(folded) ||
      HESITATION_PATTERNS.some((re) => re.test(folded))
    );
  }
  return false;
}

/**
 * Backward-compatible token check (used by browser worker & legacy tests).
 * Only matches high-confidence built-in fillers and active single-word custom entries.
 */
export function isFillerWord(text: string): boolean {
  if (isBuiltinConfirmedFiller(text)) return true;
  const norm = normalizeFillerToken(text);
  if (!norm) return false;
  const entries = loadCustomFillers();
  return entries.some(
    (e) =>
      e.enabled &&
      e.kind === "word" &&
      e.normalized === norm &&
      tokenMatchesEntryScript(text, e.script)
  );
}

/** Ids of all not-yet-deleted high-confidence filler words (Pass 1 + single-word defaults). */
export function findFillerWordIds(words: Word[]): number[] {
  return words.filter((w) => !w.deleted && isFillerWord(w.text)).map((w) => w.id);
}

/** Ids of deleted high-confidence filler words. */
export function findDeletedFillerWordIds(words: Word[]): number[] {
  return words.filter((w) => w.deleted && isFillerWord(w.text)).map((w) => w.id);
}

function isRangeCut(start: number, end: number, cuts: TimeRange[]): boolean {
  const mid = (start + end) / 2;
  return cuts.some((c) => mid >= c.start && mid < c.end);
}

function neighborContext(
  words: Word[],
  fromIdx: number,
  toIdx: number
): { contextBefore: string; contextAfter: string } {
  const before: string[] = [];
  for (let i = fromIdx - 1; i >= 0 && before.length < 3; i--) {
    if (!words[i].deleted) before.unshift(words[i].text);
  }
  const after: string[] = [];
  for (let i = toIdx + 1; i < words.length && after.length < 3; i++) {
    if (!words[i].deleted) after.push(words[i].text);
  }
  return {
    contextBefore: before.join(" "),
    contextAfter: after.join(" "),
  };
}

function nextActiveIndex(words: Word[], afterIdx: number): number {
  for (let i = afterIdx + 1; i < words.length; i++) {
    if (!words[i].deleted) return i;
  }
  return -1;
}

export interface DetectCandidatesOptions {
  words: Word[];
  transcriptLanguage?: TranscriptLanguage;
  customEntries?: CustomFillerEntry[];
  projectRules?: CustomFillerEntry[];
  untranscribed?: UntranscribedSpeechCandidate[];
  prolongations?: ProlongationCandidate[];
  aiProposals?: LocalAiProposal[];
  cuts?: TimeRange[];
  dismissedKeys?: string[];
  removedRecords?: RemovedFillerRecord[];
}

export interface FillerDetectionResult {
  candidates: FillerCandidate[];
  confirmedActive: FillerCandidate[];
  possibleActive: FillerCandidate[];
  confirmedRemovedRecords: RemovedFillerRecord[];
  possibleRemovedRecords: RemovedFillerRecord[];
}

/**
 * Execute Passes 1–6 deterministically and return separated Confirmed &
 * Possible candidate groups with deduplication and overlap safety.
 */
export function detectFillerCandidates({
  words,
  transcriptLanguage = "hinglish",
  customEntries,
  projectRules = [],
  untranscribed = [],
  prolongations = [],
  aiProposals = [],
  cuts = [],
  dismissedKeys = [],
  removedRecords = [],
}: DetectCandidatesOptions): FillerDetectionResult {
  const dismissedSet = new Set(dismissedKeys);
  const allCustom = [
    ...projectRules,
    ...(customEntries ?? loadCustomFillers()),
  ].filter(
    (entry) =>
      entry.enabled &&
      (entry.scope === "project" ||
        scopeMatchesTranscriptLanguage(entry.scope, transcriptLanguage))
  );

  // Separate single-word and multi-word custom rules
  const singleCustomMap = new Map<string, CustomFillerEntry[]>();
  const phraseCustomEntries: Array<{
    entry: CustomFillerEntry;
    tokens: string[];
  }> = [];

  for (const entry of allCustom) {
    const { tokens } = normalizeCustomExpression(entry.expression);
    if (tokens.length === 0) continue;
    if (tokens.length === 1) {
      const list = singleCustomMap.get(tokens[0]) ?? [];
      list.push(entry);
      singleCustomMap.set(tokens[0], list);
    } else {
      phraseCustomEntries.push({ entry, tokens });
    }
  }

  const norms = words.map((w) => normalizeFillerToken(w.text));
  const rawWithDash = words.map((w) => normalizeTokenPreservingDash(w.text));

  const candidates: FillerCandidate[] = [];
  const confirmedWordIds = new Set<number>();
  const possibleWordIds = new Set<number>();

  // -------------------------------------------------------------------------
  // Pass 2 (Phrases first) + Pass 2 (Words) — Personal / Project Dictionary
  // -------------------------------------------------------------------------
  const activeIndices: number[] = [];
  for (let i = 0; i < words.length; i++) {
    if (!words[i].deleted) activeIndices.push(i);
  }

  for (const { entry, tokens } of phraseCustomEntries) {
    for (let pos = 0; pos + tokens.length <= activeIndices.length; pos++) {
      const startIdx = activeIndices[pos];
      let matched = true;
      for (let k = 0; k < tokens.length; k++) {
        const wIdx = activeIndices[pos + k];
        if (
          wIdx !== startIdx + k ||
          norms[wIdx] !== tokens[k] ||
          !tokenMatchesEntryScript(words[wIdx].text, entry.script)
        ) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const firstIdx = activeIndices[pos];
      const lastIdx = activeIndices[pos + tokens.length - 1];
      const matchedWords = activeIndices
        .slice(pos, pos + tokens.length)
        .map((idx) => words[idx]);
      if (matchedWords.some((w) => confirmedWordIds.has(w.id))) continue;

      const id = `custom-${entry.id}-${matchedWords.map((w) => w.id).join("-")}`;
      const status = dismissedSet.has(id) ? "kept" : "active";
      if (status === "active") {
        for (const w of matchedWords) confirmedWordIds.add(w.id);
      }
      const ctx = neighborContext(words, firstIdx, lastIdx);
      candidates.push({
        id,
        category: "confirmed",
        source: "custom",
        wordIds: matchedWords.map((w) => w.id),
        start: matchedWords[0].start,
        end: matchedWords[matchedWords.length - 1].end,
        text: matchedWords.map((w) => w.text).join(" "),
        ...ctx,
        language: entry.language,
        reason:
          entry.source === "learned"
            ? `Learned personal filler phrase (${entry.scope}).`
            : `Custom filler phrase (${entry.scope}).`,
        confidence: 0.99,
        status,
        learned: entry.source === "learned",
      });
    }
  }

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.deleted || confirmedWordIds.has(w.id)) continue;
    const norm = norms[i];
    if (!norm) continue;
    const customList = singleCustomMap.get(norm);
    const matchedCustom = customList?.find((e) =>
      tokenMatchesEntryScript(w.text, e.script)
    );
    if (matchedCustom) {
      const id = `custom-${matchedCustom.id}-${w.id}`;
      const status = dismissedSet.has(id) ? "kept" : "active";
      if (status === "active") confirmedWordIds.add(w.id);
      const ctx = neighborContext(words, i, i);
      candidates.push({
        id,
        category: "confirmed",
        source: "custom",
        wordIds: [w.id],
        start: w.start,
        end: w.end,
        text: w.text,
        ...ctx,
        language: matchedCustom.language,
        reason:
          matchedCustom.source === "learned"
            ? `Learned filler in your dictionary (${matchedCustom.scope}).`
            : `Custom filler entry (${matchedCustom.scope}).`,
        confidence: 0.99,
        status,
        learned: matchedCustom.source === "learned",
      });
    }
  }

  // -------------------------------------------------------------------------
  // Pass 1 — Built-in High-Confidence Lexical Matching & Vocalizations
  // -------------------------------------------------------------------------
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.deleted || confirmedWordIds.has(w.id)) continue;
    if (!isBuiltinConfirmedFiller(w.text)) continue;

    const id = `builtin-${w.id}-${norms[i] || "gap"}`;
    const status = dismissedSet.has(id) ? "kept" : "active";
    if (status === "active") confirmedWordIds.add(w.id);
    const ctx = neighborContext(words, i, i);
    candidates.push({
      id,
      category: "confirmed",
      source: "builtin",
      wordIds: [w.id],
      start: w.start,
      end: w.end,
      text: w.text,
      ...ctx,
      language: transcriptLanguage,
      reason: "High-confidence vocal hesitation / filled pause.",
      confidence: 0.97,
      status,
      learned: false,
    });
  }

  // -------------------------------------------------------------------------
  // Pass 3A — Contextual Discourse Markers & Bigrams ("possible")
  // -------------------------------------------------------------------------
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.deleted || confirmedWordIds.has(w.id) || possibleWordIds.has(w.id)) {
      continue;
    }
    const n1 = norms[i];
    if (!n1) continue;

    const j = nextActiveIndex(words, i);
    if (j !== -1 && !confirmedWordIds.has(words[j].id) && !possibleWordIds.has(words[j].id)) {
      const bigram = `${n1} ${norms[j]}`;
      const bigramEntry = BUILTIN_CONTEXTUAL_BIGRAM_MAP[bigram];
      if (bigramEntry) {
        const key = `ctx-bigram-${w.id}-${words[j].id}`;
        const status = dismissedSet.has(key) ? "kept" : "active";
        if (status === "active") {
          possibleWordIds.add(w.id);
          possibleWordIds.add(words[j].id);
        }
        const ctx = neighborContext(words, i, j);
        candidates.push({
          id: key,
          category: "possible",
          source: "contextual",
          wordIds: [w.id, words[j].id],
          start: w.start,
          end: words[j].end,
          text: `${w.text} ${words[j].text}`,
          ...ctx,
          language: bigramEntry.language,
          reason: `Contextual phrase ('${bigramEntry.expression}') — verify before removing.`,
          confidence: 0.65,
          status,
          learned: false,
        });
        continue;
      }
    }

    // Romanized <Lang>ish markers only match a transcript in that exact mode.
    const singleEntry =
      BUILTIN_CONTEXTUAL_SINGLE_MAP[n1] ?? romanIndicContextualEntry(n1, transcriptLanguage);
    if (singleEntry) {
      // Never flag Hindi grammatical "तो" as English or English "to" as Hindi
      if (n1 === "to" || (singleEntry.language === "en" && transcriptLanguage === "hi" && singleEntry.script === "Latin" && n1 === "ok")) {
        continue;
      }
      const key = `ctx-${w.id}-${n1}`;
      const status = dismissedSet.has(key) ? "kept" : "active";
      if (status === "active") possibleWordIds.add(w.id);
      const ctx = neighborContext(words, i, i);
      candidates.push({
        id: key,
        category: "possible",
        source: "contextual",
        wordIds: [w.id],
        start: w.start,
        end: w.end,
        text: w.text,
        ...ctx,
        language: singleEntry.language,
        reason: `Contextual ${singleEntry.category.replace("-", " ")} ('${singleEntry.expression}') — may carry meaning.`,
        confidence: 0.6,
        status,
        learned: false,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Pass 3B — Repetitions & False Starts ("possible")
  // Protects legitimate Hindi lexical reduplication (धीरे धीरे, अलग-अलग, साथ साथ).
  // -------------------------------------------------------------------------
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.deleted || confirmedWordIds.has(w.id) || possibleWordIds.has(w.id)) {
      continue;
    }

    // Check dashed false start (e.g. "जा—", "अच्-", "बिल्-")
    const dashForm = rawWithDash[i];
    if (FALSE_START_DASH_RE.test(dashForm) && dashForm.length >= 2) {
      const key = `false-start-${w.id}`;
      const status = dismissedSet.has(key) ? "kept" : "active";
      if (status === "active") possibleWordIds.add(w.id);
      const ctx = neighborContext(words, i, i);
      candidates.push({
        id: key,
        category: "possible",
        source: "false-start",
        wordIds: [w.id],
        start: w.start,
        end: w.end,
        text: w.text,
        ...ctx,
        language: transcriptLanguage,
        reason: "Possible false start / abandoned fragment.",
        confidence: 0.72,
        status,
        learned: false,
      });
      continue;
    }

    // Check hyphenated repetition inside one token (e.g. मैं-मैं, वो-वो, ये-ये, जी-जी, नहीं-नहीं)
    const hyphMatch = w.text.trim().match(HYPHENATED_REPETITION_RE);
    if (hyphMatch) {
      const stem = normalizeFillerToken(hyphMatch[1]);
      if (stem && !HINDI_LEXICAL_REDUPLICATIONS.has(stem)) {
        const key = `rep-hyph-${w.id}`;
        const status = dismissedSet.has(key) ? "kept" : "active";
        if (status === "active") possibleWordIds.add(w.id);
        const ctx = neighborContext(words, i, i);
        candidates.push({
          id: key,
          category: "possible",
          source: "repetition",
          wordIds: [w.id],
          start: w.start,
          end: w.end,
          text: w.text,
          ...ctx,
          language: transcriptLanguage,
          reason: "Hyphenated word repetition — review before removing.",
          confidence: 0.78,
          status,
          learned: false,
        });
        continue;
      }
    }

    // Consecutive identical spoken tokens ("मैं मैं", "I I")
    const norm = norms[i];
    const j = nextActiveIndex(words, i);
    if (
      norm &&
      j !== -1 &&
      norms[j] === norm &&
      !confirmedWordIds.has(words[j].id) &&
      !possibleWordIds.has(words[j].id) &&
      !HINDI_LEXICAL_REDUPLICATIONS.has(norm)
    ) {
      const second = words[j];
      if (second.start - w.end <= 0.7) {
        const key = `rep-word-${w.id}`;
        const status = dismissedSet.has(key) ? "kept" : "active";
        if (status === "active") possibleWordIds.add(w.id);
        const ctx = neighborContext(words, i, i);
        candidates.push({
          id: key,
          category: "possible",
          source: "repetition",
          wordIds: [w.id],
          start: w.start,
          end: w.end,
          text: w.text,
          ...ctx,
          language: transcriptLanguage,
          reason: `Repeated word before "${second.text}" — possible stutter.`,
          confidence: 0.75,
          status,
          learned: false,
        });
        continue;
      }
    }

    // Consecutive repeated 2-word phrase ("मैंने content, मैंने content", "इसलिए मैं, इसलिए मैं")
    const k2 = j !== -1 ? nextActiveIndex(words, j) : -1;
    const k3 = k2 !== -1 ? nextActiveIndex(words, k2) : -1;
    if (
      norm &&
      j !== -1 &&
      k2 !== -1 &&
      k3 !== -1 &&
      norms[k2] === norm &&
      norms[k3] === norms[j] &&
      !confirmedWordIds.has(words[j].id) &&
      !possibleWordIds.has(words[j].id) &&
      words[k2].start - words[j].end <= 1.5 &&
      !(HINDI_LEXICAL_REDUPLICATIONS.has(norm) && norm === norms[j])
    ) {
      const key = `rep-phrase-${w.id}-${words[j].id}`;
      const status = dismissedSet.has(key) ? "kept" : "active";
      if (status === "active") {
        possibleWordIds.add(w.id);
        possibleWordIds.add(words[j].id);
      }
      const ctx = neighborContext(words, i, j);
      candidates.push({
        id: key,
        category: "possible",
        source: "repetition",
        wordIds: [w.id, words[j].id],
        start: w.start,
        end: words[j].end,
        text: `${w.text} ${words[j].text}`,
        ...ctx,
        language: transcriptLanguage,
        reason: `Repeated phrase before "${words[k2].text} ${words[k3].text}".`,
        confidence: 0.74,
        status,
        learned: false,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Pass 5 — Textual & Acoustic Prolongations ("possible")
  // -------------------------------------------------------------------------
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.deleted || confirmedWordIds.has(w.id) || possibleWordIds.has(w.id)) {
      continue;
    }
    if (!isTextualProlongation(w.text)) continue;

    const key = `prolong-text-${w.id}`;
    const status = dismissedSet.has(key) ? "kept" : "active";
    if (status === "active") possibleWordIds.add(w.id);
    const ctx = neighborContext(words, i, i);
    candidates.push({
      id: key,
      category: "possible",
      source: "prolongation",
      wordIds: [w.id],
      start: w.start,
      end: w.end,
      text: w.text,
      ...ctx,
      language: transcriptLanguage,
      reason: "Stretched / prolonged vocal spelling — verify before cutting.",
      confidence: 0.68,
      status,
      learned: false,
    });
  }

  const wordById = new Map<number, Word>(words.map((w) => [w.id, w]));
  for (const p of prolongations) {
    const w = wordById.get(p.wordId);
    if (!w || w.deleted || confirmedWordIds.has(w.id) || possibleWordIds.has(w.id)) {
      continue;
    }
    const status = dismissedSet.has(p.key) ? "kept" : "active";
    if (status === "active") possibleWordIds.add(w.id);
    const idx = words.findIndex((item) => item.id === w.id);
    const ctx = idx >= 0 ? neighborContext(words, idx, idx) : { contextBefore: "", contextAfter: "" };
    candidates.push({
      id: p.key,
      category: "possible",
      source: "prolongation",
      wordIds: [w.id],
      start: p.start,
      end: p.end,
      text: p.text,
      ...ctx,
      language: transcriptLanguage,
      reason: p.reason,
      confidence: 0.55,
      status,
      learned: false,
    });
  }

  // -------------------------------------------------------------------------
  // Pass 4 — WhisperX / VAD Untranscribed Acoustic Gaps ("possible", never auto-cut)
  // -------------------------------------------------------------------------
  for (const gap of untranscribed) {
    if (isRangeCut(gap.start, gap.end, cuts)) continue;
    const status = dismissedSet.has(gap.key) ? "kept" : "active";
    candidates.push({
      id: gap.key,
      category: "possible",
      source: "acoustic-gap",
      wordIds: [],
      start: gap.start,
      end: gap.end,
      text: "Untranscribed speech",
      contextBefore: gap.beforeText,
      contextAfter: gap.afterText,
      language: transcriptLanguage,
      reason: gap.reason,
      confidence: 0.5,
      status,
      learned: false,
    });
  }

  // -------------------------------------------------------------------------
  // Pass 6 — Optional Local AI Proposals ("possible")
  // -------------------------------------------------------------------------
  for (const ai of aiProposals) {
    if (
      ai.wordIds.some((id) => {
        const w = wordById.get(id);
        return !w || w.deleted || confirmedWordIds.has(id) || possibleWordIds.has(id);
      })
    ) {
      continue;
    }
    const status = dismissedSet.has(ai.key) ? "kept" : "active";
    if (status === "active") {
      for (const id of ai.wordIds) possibleWordIds.add(id);
    }
    const firstIdx = words.findIndex((w) => w.id === ai.wordIds[0]);
    const lastIdx = words.findIndex((w) => w.id === ai.wordIds[ai.wordIds.length - 1]);
    const ctx =
      firstIdx >= 0 && lastIdx >= 0
        ? neighborContext(words, firstIdx, lastIdx)
        : { contextBefore: "", contextAfter: "" };
    candidates.push({
      id: ai.key,
      category: "possible",
      source: "local-ai",
      wordIds: ai.wordIds,
      start: ai.start,
      end: ai.end,
      text: ai.text,
      ...ctx,
      language: transcriptLanguage,
      reason: ai.reason,
      confidence: 0.62,
      status,
      learned: false,
    });
  }

  candidates.sort((a, b) => a.start - b.start || a.end - b.end);

  const confirmedActive = candidates.filter(
    (c) => c.category === "confirmed" && c.status === "active"
  );
  const possibleActive = candidates.filter(
    (c) => c.category === "possible" && c.status === "active"
  );

  // Track category-owned removed records so Restore Fillers vs Restore Possible
  // never collide, plus legacy fallback for deleted high-confidence words.
  const trackedWordIds = new Set<number>();
  const confirmedRemovedRecords: RemovedFillerRecord[] = [];
  const possibleRemovedRecords: RemovedFillerRecord[] = [];

  for (const rec of removedRecords) {
    for (const id of rec.wordIds) trackedWordIds.add(id);
    if (rec.category === "confirmed") {
      const stillRemoved =
        rec.wordIds.length === 0 ||
        rec.wordIds.some((id) => wordById.get(id)?.deleted);
      if (stillRemoved) confirmedRemovedRecords.push(rec);
    } else {
      const stillRemoved =
        rec.wordIds.length > 0
          ? rec.wordIds.some((id) => wordById.get(id)?.deleted)
          : isRangeCut(rec.start, rec.end, cuts);
      if (stillRemoved) possibleRemovedRecords.push(rec);
    }
  }

  for (const w of words) {
    if (!w.deleted || trackedWordIds.has(w.id)) continue;
    if (isBuiltinConfirmedFiller(w.text) || isFillerWord(w.text)) {
      confirmedRemovedRecords.push({
        id: `legacy-confirmed-${w.id}`,
        category: "confirmed",
        source: isBuiltinConfirmedFiller(w.text) ? "builtin" : "custom",
        wordIds: [w.id],
        start: w.start,
        end: w.end,
        text: w.text,
      });
    }
  }

  return {
    candidates,
    confirmedActive,
    possibleActive,
    confirmedRemovedRecords,
    possibleRemovedRecords,
  };
}

/**
 * Backward-compatible helper retained for existing unit tests: returns ONLY
 * "possible" candidates mapped to `FillerReviewCandidate[]`.
 */
export function findFillerReviewCandidates(
  words: Word[],
  {
    untranscribed = [],
    cuts = [],
    dismissedKeys = [],
    transcriptLanguage = "hinglish",
  }: {
    untranscribed?: UntranscribedSpeechCandidate[];
    cuts?: TimeRange[];
    dismissedKeys?: string[];
    transcriptLanguage?: TranscriptLanguage;
  } = {}
): FillerReviewCandidate[] {
  const { possibleActive } = detectFillerCandidates({
    words,
    transcriptLanguage,
    untranscribed,
    cuts,
    dismissedKeys,
  });
  return possibleActive.map((c) => ({
    key: c.id,
    category:
      c.source === "acoustic-gap" ? "untranscribed-speech" : "contextual-marker",
    wordIds: c.wordIds,
    text: c.text,
    start: c.start,
    end: c.end,
    contextBefore: c.contextBefore,
    contextAfter: c.contextAfter,
    reason: c.reason,
  }));
}
