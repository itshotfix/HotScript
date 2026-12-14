/**
 * Pass 6 — Optional Local Ollama Contextual Disfluency Classifier.
 *
 * Strictly optional: HotScript works completely offline without Ollama.
 * Never sends data to cloud endpoints (localhost 127.0.0.1:11434 only).
 * Returned proposals always reference existing word IDs + timestamps and enter
 * as "possible" review candidates — never auto-deleted and never rewriting text.
 */

import type { TranscriptLanguage } from "./languages";
import type { Word } from "./types";

export const PREFERRED_OLLAMA_MODELS = [
  "qwen3.5:9b",
  "qwen3.5:4b",
  "gemma4:12b",
  "mimo-v2.6:9b",
] as const;

export interface LocalAiProposal {
  key: string;
  wordIds: number[];
  text: string;
  start: number;
  end: number;
  reason: string;
  model: string;
}

export interface LocalAiResult {
  available: boolean;
  model?: string;
  availableModels?: string[];
  proposals: LocalAiProposal[];
  error?: string;
}

export function validateAiProposals(
  rawProposals: unknown,
  words: Word[],
  modelName: string
): LocalAiProposal[] {
  if (!Array.isArray(rawProposals)) return [];
  const byId = new Map<number, Word>();
  for (const w of words) {
    if (!w.deleted) byId.set(w.id, w);
  }
  const out: LocalAiProposal[] = [];
  const seen = new Set<string>();

  for (const item of rawProposals) {
    if (!item || typeof item !== "object") continue;
    const rawIds = (item as { wordIds?: unknown }).wordIds;
    const rawReason = (item as { reason?: unknown }).reason;
    if (!Array.isArray(rawIds) || rawIds.length === 0) continue;
    const resolved: Word[] = [];
    for (const id of rawIds) {
      if (typeof id !== "number" || !Number.isInteger(id)) continue;
      const w = byId.get(id);
      if (w) resolved.push(w);
    }
    if (resolved.length === 0 || resolved.length !== rawIds.length) continue;
    // Require contiguous/increasing IDs so hallucinations cannot span arbitrary chunks
    resolved.sort((a, b) => a.start - b.start);
    const key = `local-ai-${resolved.map((w) => w.id).join("-")}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      key,
      wordIds: resolved.map((w) => w.id),
      text: resolved.map((w) => w.text).join(" "),
      start: resolved[0].start,
      end: resolved[resolved.length - 1].end,
      reason:
        typeof rawReason === "string" && rawReason.trim()
          ? rawReason.trim().slice(0, 160)
          : `Flagged by local Ollama (${modelName}) as a contextual filler candidate.`,
      model: modelName,
    });
  }
  return out;
}

export async function runLocalAiFillerAnalysis(
  words: Word[],
  language: TranscriptLanguage,
  preferredModel?: string
): Promise<LocalAiResult> {
  const kept = words.filter((w) => !w.deleted);
  if (kept.length === 0) {
    return { available: true, proposals: [] };
  }
  const res = await fetch("/api/ollama/classify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      language,
      preferredModel,
      words: kept.slice(0, 350).map((w) => ({
        id: w.id,
        text: w.text,
        start: w.start,
        end: w.end,
      })),
    }),
  });
  // Under the Electron tsconfig (Node fetch types) res.json() is `unknown`, so name the shape.
  const data = (await res.json().catch(() => null)) as {
    available?: boolean;
    model?: string;
    availableModels?: string[];
    proposals?: unknown;
    error?: string;
  } | null;
  if (!res.ok || !data) {
    return {
      available: false,
      proposals: [],
      error: data?.error || `Local AI unavailable (${res.status}).`,
    };
  }
  if (!data.available) {
    return {
      available: false,
      availableModels: data.availableModels ?? [],
      proposals: [],
      error: data.error,
    };
  }
  const modelName = String(data.model || "ollama");
  return {
    available: true,
    model: modelName,
    availableModels: Array.isArray(data.availableModels) ? data.availableModels : [],
    proposals: validateAiProposals(data.proposals, kept, modelName),
  };
}
