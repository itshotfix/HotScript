/**
 * Cloudflare Worker that receives "Share fillers" from the web and desktop apps
 * and files them as GitHub issues for review. All logic is in lib/fillerRelay.ts.
 *
 * Secrets / vars (set with wrangler, never in client code):
 *   GITHUB_FILLER_TOKEN            fine-grained token, Issues: read & write on itshotfix/HotScript only
 *   FILLER_RELAY_ALLOWED_ORIGINS   comma-separated extra origins, e.g. the hosted web app's URL
 *   GITHUB_FILLER_REPO             optional, defaults to itshotfix/HotScript
 * Optional binding: FILLER_RATE_LIMIT (Workers rate-limit binding, see wrangler.toml).
 */
import { handleFillerRelayRequest, parseAllowedOrigins } from "../lib/fillerRelay";

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  GITHUB_FILLER_TOKEN?: string;
  GITHUB_FILLER_REPO?: string;
  FILLER_RELAY_ALLOWED_ORIGINS?: string;
  FILLER_RATE_LIMIT?: RateLimitBinding;
}

// Fallback limiter when no binding is configured: per isolate, so it only
// slows a single burst down; GitHub's own issue-creation limits sit behind it.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 5;
const recent = new Map<string, number[]>();
function allowInIsolate(key: string): boolean {
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= MAX_PER_WINDOW) return false;
  hits.push(now);
  recent.set(key, hits);
  if (recent.size > 5000) recent.clear();
  return true;
}

const worker = {
  async fetch(req: Request, env: Env): Promise<Response> {
    return handleFillerRelayRequest(req, {
      token: env.GITHUB_FILLER_TOKEN,
      repo: env.GITHUB_FILLER_REPO,
      allowedOrigins: parseAllowedOrigins(env.FILLER_RELAY_ALLOWED_ORIGINS),
      allow: async (key) =>
        env.FILLER_RATE_LIMIT
          ? (await env.FILLER_RATE_LIMIT.limit({ key })).success
          : allowInIsolate(key),
    });
  },
};

export default worker;
