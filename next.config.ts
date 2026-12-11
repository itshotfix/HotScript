import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

// Telemetry reports which version is in use, so the client needs the version at
// build time. Read from package.json rather than duplicated in a constant that
// `npm version` would silently leave stale.
const { version } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8")
) as { version: string };

// STATIC_EXPORT=1 emits the static bundle shipped to both targets: a hosted web
// build (e.g. on Vercel, which sends the cross-origin isolation headers from
// vercel.json) and the Electron shell (which sets them
// itself in electron/main.ts). Both serve from the root, so there is no
// basePath. The headers() below only covers `next dev`, where neither applies.
const isExport = process.env.STATIC_EXPORT === "1";
// Allow disabling COOP/COEP headers (e.g. `DISABLE_COOP_COEP=1 next start`) to
// test or serve HotScript in non-isolated compatibility mode. When enabled (the
// default), cross-origin isolation unlocks SharedArrayBuffer for multi-threaded
// `@ffmpeg/core-mt` audio extraction and multi-threaded `onnxruntime-web` WASM.
// Without these headers, HotScript still runs in any modern browser by falling
// back to single-threaded WASM cores (see docs/CROSS-ORIGIN-ISOLATION.md).
const disableIsolationHeaders = process.env.DISABLE_COOP_COEP === "1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Hide the Next.js dev-tools badge (route / bundler info): it is developer
  // chrome, not part of the app, and only ever shows under `next dev`.
  devIndicators: false,
  // Sentry stack traces are unreadable against a minified bundle. The source is
  // public anyway, so serving maps costs no secrecy and saves an upload step for
  // the web build — Sentry fetches them from the hosted site on demand.
  productionBrowserSourceMaps: true,
  // Inlined into the client bundle at build time (both targets are static, so
  // there is no runtime env to read this from).
  env: { NEXT_PUBLIC_APP_VERSION: version },
  // parakeet.js ships as raw ESM from src/; timeline/CFB helpers ship modern
  // syntax. Transpile all three for the Next bundler.
  transpilePackages: ["@chatoctopus/timeline", "cfb", "parakeet.js"],
  // The local API routes (app/api/**/route.server.ts) run programs on this
  // computer, so they exist only under `next dev` / `next start`. A static
  // export can't contain dynamic route handlers at all, and the desktop app
  // reaches the same code over Electron IPC instead, so the export leaves the
  // `server.ts` extension out and Next skips those files.
  pageExtensions: isExport
    ? ["tsx", "ts", "jsx", "js"]
    : ["tsx", "ts", "jsx", "js", "server.ts"],
  ...(isExport
    ? {
        output: "export" as const,
        images: { unoptimized: true },
      }
    : disableIsolationHeaders
      ? {}
      : {
          // Optional Max Performance Mode: SharedArrayBuffer (used by
          // `@ffmpeg/core-mt` and `onnxruntime-web` multi-threading when
          // `window.crossOriginIsolated` is true) requires cross-origin
          // isolation over HTTPS or localhost. "require-corp" is used rather
          // than "credentialless" because WebKit treats credentialless as
          // unsafe-none. All same-origin static assets (scripts, WASM, workers,
          // images) also send `Cross-Origin-Resource-Policy: same-origin` so
          // they load cleanly under COEP. If deployed without these headers,
          // HotScript automatically falls back to single-threaded WASM.
          async headers() {
            return [
              {
                source: "/(.*)",
                headers: [
                  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
                  { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
                  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
                ],
              },
            ];
          },
        }),
};

export default nextConfig;
