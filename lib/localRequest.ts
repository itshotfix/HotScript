/**
 * Server-only guard shared by the local API routes (`/api/transcribe`,
 * `/api/ollama/classify`). These routes can run programs on this computer, so
 * they must only answer pages served from this computer.
 *
 * The `Host` header alone is not proof: any non-browser client can set it. The
 * real protection is that `npm run dev` / `npm start` bind to 127.0.0.1 (see
 * package.json). This check adds the browser-side layer: a page on another
 * site always sends its own `Origin`, so a foreign origin is refused.
 */

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostnameOf(hostHeader: string | null): string | null {
  if (!hostHeader) return null;
  const value = hostHeader.trim().toLowerCase();
  // "[::1]:3000" → "[::1]"; "localhost:3000" → "localhost"
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    return end === -1 ? null : value.slice(0, end + 1);
  }
  return value.split(":")[0] || null;
}

export function isLocalRequest(request: { headers: Headers }): boolean {
  const host = hostnameOf(request.headers.get("host"));
  if (!host || !LOOPBACK_HOSTS.has(host)) return false;

  const origin = request.headers.get("origin");
  // No Origin: same-origin navigation or a local tool such as curl.
  if (!origin) return true;
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}
