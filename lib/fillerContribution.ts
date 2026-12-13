/**
 * Privacy-safe preparation and submission of user-taught filler words.
 *
 * Only sends sanitized filler expressions + language + script + category (never
 * transcripts, audio, filenames, or notes). Submissions go to a review queue
 * (GitHub Issues labeled `filler-submission` + `needs-review`) and are never
 * auto-merged into HotScript's built-in lexicon.
 */

import { NEW_ISSUE_URL } from "./brand";
import type { CustomFillerEntry, CustomFillerLanguage } from "./customFillers";
import { validateRelayItem } from "./fillerRelay";
import {
  BUILTIN_CONFIRMED_SET,
  BUILTIN_CONTEXTUAL_SINGLE_MAP,
  PROTECTED_HINDI_WORDS,
  romanIndicContextualEntry,
} from "./lexicon";

export interface FillerContributionItem {
  expression: string;
  normalized: string;
  language: CustomFillerLanguage;
  script: CustomFillerEntry["script"];
  category: CustomFillerEntry["category"];
}

export interface FillerContributionPayload {
  version: string;
  app: "Desktop app" | "Web app";
  entries: FillerContributionItem[];
}

const MAX_CONTRIBUTION_ITEMS = 50;
/** Browsers and GitHub start refusing long URLs around 8 KB. */
const MAX_ISSUE_URL_LENGTH = 7500;

/** Shares only what the relay would accept, and nothing HotScript already knows. */
export function isEligibleFillerContribution(entry: CustomFillerEntry): boolean {
  const norm = entry.normalized.trim();
  if (!norm) return false;
  if (
    !validateRelayItem({
      expression: entry.expression,
      language: entry.language,
      script: entry.script,
      category: entry.category,
    })
  ) {
    return false;
  }
  if (
    BUILTIN_CONFIRMED_SET.has(norm) ||
    Boolean(BUILTIN_CONTEXTUAL_SINGLE_MAP[norm]) ||
    Boolean(romanIndicContextualEntry(norm, entry.language)) ||
    PROTECTED_HINDI_WORDS.has(norm)
  ) {
    return false;
  }
  return true;
}

export function sanitizeFillerContributions(
  entries: readonly CustomFillerEntry[]
): FillerContributionItem[] {
  const seen = new Set<string>();
  const out: FillerContributionItem[] = [];
  for (const entry of entries) {
    if (!isEligibleFillerContribution(entry)) continue;
    const key = `${entry.language}:${entry.normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      expression: entry.expression.trim(),
      normalized: entry.normalized.trim(),
      language: entry.language,
      script: entry.script,
      category: entry.category,
    });
    if (out.length >= MAX_CONTRIBUTION_ITEMS) break;
  }
  return out;
}

/**
 * Where "Share" posts. Static builds (hosted web, desktop) bake in
 * NEXT_PUBLIC_FILLER_RELAY_URL; without it they skip straight to the prefilled
 * GitHub issue. Only `next dev` has the local /api route.
 */
export function resolveFillerRelayUrl(): string | null {
  const configured = process.env.NEXT_PUBLIC_FILLER_RELAY_URL?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "development") return "/api/contribute-fillers";
  return null;
}

/**
 * Prefilled "new issue" link for the fallback path. It uses the
 * filler_submission issue form, whose `labels` put the issue in the review
 * queue even when the person filing it cannot set labels. Items that would push
 * the URL past MAX_ISSUE_URL_LENGTH are left out; `count` says how many fit.
 */
export function buildFillerContributionIssueUrl(items: readonly FillerContributionItem[]): {
  url: string;
  count: number;
} {
  const build = (subset: readonly FillerContributionItem[]) => {
    const langs = Array.from(new Set(subset.map((i) => i.language))).join(", ");
    const lines = subset
      .map((i) => `${i.expression} | ${i.language} | ${i.script} | ${i.category}`)
      .join("\n");
    const params = new URLSearchParams({
      template: "filler_submission.yml",
      title: `[Filler submission] ${langs} (${subset.length} item${subset.length === 1 ? "" : "s"})`,
      fillers: lines,
    });
    return `${NEW_ISSUE_URL}?${params.toString()}`;
  };
  let count = items.length;
  let url = build(items);
  while (count > 1 && url.length > MAX_ISSUE_URL_LENGTH) {
    count--;
    url = build(items.slice(0, count));
  }
  return { url, count };
}

export type SubmitContributionResult =
  | { ok: true; mode: "relay"; count: number; issueUrl?: string }
  | { ok: true; mode: "github-url"; count: number; issueUrl: string }
  | { ok: false; error: string };

export async function submitFillerContributions(
  entries: readonly CustomFillerEntry[],
  app: "Desktop app" | "Web app"
): Promise<SubmitContributionResult> {
  const items = sanitizeFillerContributions(entries);
  if (items.length === 0) {
    return {
      ok: false,
      error: "No new custom fillers to share (built-in words are already included).",
    };
  }

  const payload: FillerContributionPayload = {
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? "unknown",
    app,
    entries: items,
  };

  const relayUrl = resolveFillerRelayUrl();
  if (relayUrl) {
    try {
      const res = await fetch(relayUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          issueUrl?: string;
          count?: number;
        };
        return {
          ok: true,
          mode: "relay",
          count: typeof data.count === "number" ? data.count : items.length,
          issueUrl: data.issueUrl,
        };
      }
    } catch {
      // Relay offline: fall through to the prefilled GitHub issue.
    }
  }

  const fallback = buildFillerContributionIssueUrl(items);
  return {
    ok: true,
    mode: "github-url",
    count: fallback.count,
    issueUrl: fallback.url,
  };
}
