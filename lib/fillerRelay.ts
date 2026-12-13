/**
 * Filler contribution relay: turns a user's opt-in "Share" of custom filler
 * words into one GitHub issue labelled `filler-submission` + `needs-review`.
 *
 * Runs on the server only (the Cloudflare Worker in relay/ and, under
 * `next dev`, app/api/contribute-fillers/route.server.ts). It holds the GitHub
 * token, so everything from the client is treated as untrusted: strict
 * allowlists for language/script/category, a letters-only expression, a fixed
 * origin list, a body-size cap, and nothing echoed back from GitHub.
 *
 * Standard Fetch API only (Request/Response), so the same code runs in Node
 * and in Workers.
 */

import { CUSTOM_FILLER_LANGUAGES } from "./customFillers";

export const FILLER_SUBMISSION_LABELS = ["filler-submission", "needs-review"] as const;
export const MAX_RELAY_ENTRIES = 50;
const MAX_BODY_BYTES = 16 * 1024;

const ALLOWED_LANGUAGES: ReadonlySet<string> = new Set(CUSTOM_FILLER_LANGUAGES.map((l) => l.value));
const ALLOWED_SCRIPTS: ReadonlySet<string> = new Set([
  "Devanagari",
  "Latin",
  "Urdu",
  "Mixed",
  "Other",
]);
const ALLOWED_CATEGORIES: ReadonlySet<string> = new Set([
  "filled-pause",
  "hesitation-marker",
  "interjection",
  "repetition",
  "false-start",
  "prolongation",
  "self-correction",
  "acoustic-only",
]);
/** Letters and combining marks (any script), spaces, apostrophes, hyphens. No
 *  digits, URLs, emails, @mentions, backticks or Markdown. */
const EXPRESSION_RE = /^[\p{L}\p{M}][\p{L}\p{M}' \-]*$/u;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,20})?$/;

/** Origins of the shipped apps. Extra ones come from FILLER_RELAY_ALLOWED_ORIGINS. */
export const DEFAULT_RELAY_ORIGINS = [
  "app://localhost", // desktop app (electron/main.ts)
  "http://127.0.0.1:3000", // next dev
  "http://localhost:3000",
];

export interface RelayItem {
  expression: string;
  language: string;
  script: string;
  category: string;
}

export interface FillerRelayEnv {
  token: string | undefined;
  /** "owner/name"; defaults to itshotfix/HotScript. */
  repo?: string;
  allowedOrigins: readonly string[];
  /** Optional limiter (e.g. a Workers rate-limit binding). false = over the limit. */
  allow?: (key: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
}

export function parseAllowedOrigins(extra: string | undefined): string[] {
  const list = (extra ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return Array.from(new Set([...DEFAULT_RELAY_ORIGINS, ...list]));
}

export function validateRelayItem(raw: unknown): RelayItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.expression !== "string" ||
    typeof r.language !== "string" ||
    typeof r.script !== "string" ||
    typeof r.category !== "string"
  ) {
    return null;
  }
  const expression = r.expression.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!expression || expression.length > 48) return null;
  if (expression.split(" ").length > 3) return null;
  if (!EXPRESSION_RE.test(expression)) return null;
  if (!ALLOWED_LANGUAGES.has(r.language)) return null;
  if (!ALLOWED_SCRIPTS.has(r.script)) return null;
  if (!ALLOWED_CATEGORIES.has(r.category)) return null;
  return { expression, language: r.language, script: r.script, category: r.category };
}

export function validateRelayPayload(body: unknown): {
  items: RelayItem[];
  app: "Desktop app" | "Web app";
  version: string;
} | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.entries) || b.entries.length === 0) return null;
  const seen = new Set<string>();
  const items: RelayItem[] = [];
  for (const raw of b.entries.slice(0, MAX_RELAY_ENTRIES)) {
    const item = validateRelayItem(raw);
    if (!item) continue;
    const key = `${item.language}:${item.expression.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  if (items.length === 0) return null;
  const app = b.app === "Desktop app" ? "Desktop app" : "Web app";
  const version =
    typeof b.version === "string" && VERSION_RE.test(b.version) ? b.version : "unknown";
  return { items, app, version };
}

/** Issue title and body. Every interpolated value has passed the allowlists above. */
export function buildRelayIssue(
  items: readonly RelayItem[],
  app: string,
  version: string
): { title: string; body: string } {
  const langs = Array.from(new Set(items.map((i) => i.language))).join(", ");
  const rows = items
    .map((i) => `| \`${i.expression}\` | \`${i.language}\` | ${i.script} | ${i.category} |`)
    .join("\n");
  return {
    title: `[Filler submission] ${langs} (${items.length} item${items.length === 1 ? "" : "s"})`,
    body: [
      `Submitted from the ${app} (v${version}) for human review before anything is added to \`lib/lexicon.ts\`.`,
      "",
      "| Expression | Language | Script | Category |",
      "| --- | --- | --- | --- |",
      rows,
      "",
      "```json",
      JSON.stringify(items),
      "```",
    ].join("\n"),
  };
}

function corsHeaders(origin: string | null, allowed: readonly string[]): Record<string, string> {
  const h: Record<string, string> = { Vary: "Origin" };
  if (origin && allowed.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(status: number, data: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

/** Handle one relay request end to end. */
export async function handleFillerRelayRequest(
  req: Request,
  env: FillerRelayEnv
): Promise<Response> {
  const origin = req.headers.get("Origin");
  const cors = corsHeaders(origin, env.allowedOrigins);
  const originOk = origin !== null && env.allowedOrigins.includes(origin);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: originOk ? 204 : 403, headers: cors });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed." }, { ...cors, Allow: "POST, OPTIONS" });
  }
  if (!originOk) return json(403, { error: "Origin not allowed." }, cors);

  const token = env.token?.trim();
  if (!token) return json(503, { error: "Filler relay is not configured." }, cors);

  if (env.allow) {
    const key = req.headers.get("CF-Connecting-IP") ?? origin;
    if (!(await env.allow(key)))
      return json(429, { error: "Too many submissions. Try again later." }, cors);
  }

  const declared = Number(req.headers.get("Content-Length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(413, { error: "Payload too large." }, cors);
  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json(413, { error: "Payload too large." }, cors);
    body = JSON.parse(text);
  } catch {
    return json(400, { error: "Invalid JSON body." }, cors);
  }

  const payload = validateRelayPayload(body);
  if (!payload) return json(400, { error: "No eligible filler entries." }, cors);

  const repo = env.repo?.trim() || "itshotfix/HotScript";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return json(500, { error: "Relay misconfigured." }, cors);
  const issue = buildRelayIssue(payload.items, payload.app, payload.version);
  const doFetch = env.fetchImpl ?? fetch;
  let ghRes: Response;
  try {
    ghRes = await doFetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "HotScript-Filler-Relay",
      },
      body: JSON.stringify({ ...issue, labels: [...FILLER_SUBMISSION_LABELS] }),
    });
  } catch {
    return json(502, { error: "Could not reach GitHub." }, cors);
  }
  if (!ghRes.ok) return json(502, { error: `GitHub refused the issue (${ghRes.status}).` }, cors);

  const created = (await ghRes.json().catch(() => ({}))) as { html_url?: unknown };
  const issueUrl =
    typeof created.html_url === "string" &&
    created.html_url.startsWith(`https://github.com/${repo}/issues/`)
      ? created.html_url
      : undefined;
  return json(200, { ok: true, count: payload.items.length, issueUrl }, cors);
}
