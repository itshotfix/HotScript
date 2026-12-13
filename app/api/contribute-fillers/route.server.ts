// Local copy of the filler relay, for testing under `next dev` / `next start`
// only (static exports leave `.server.ts` routes out; see next.config.ts). The
// shipped apps post to the Cloudflare Worker in relay/, which runs the same code.
import { handleFillerRelayRequest, parseAllowedOrigins } from "@/lib/fillerRelay";

function env() {
  return {
    token: process.env.GITHUB_FILLER_TOKEN,
    repo: process.env.GITHUB_FILLER_REPO,
    allowedOrigins: parseAllowedOrigins(process.env.FILLER_RELAY_ALLOWED_ORIGINS),
  };
}

export async function POST(req: Request) {
  return handleFillerRelayRequest(req, env());
}

export async function OPTIONS(req: Request) {
  return handleFillerRelayRequest(req, env());
}
