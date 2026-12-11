"use client";

import { useSyncExternalStore } from "react";
import { detectRuntimeCapabilities } from "@/lib/wasmFeatures";

/**
 * - `"ready"` — Wasm SIMD + cross-origin isolation (`SharedArrayBuffer`
 *   available): multi-threaded WASM acceleration is enabled.
 * - `"single-threaded"` — Wasm SIMD is available, but cross-origin isolation
 *   or multi-threading is unavailable. The editor runs in compatibility mode
 *   using single-threaded `@ffmpeg/core` and `onnxruntime-web` (`numThreads = 1`).
 * - `"no-simd"` — the CPU/engine cannot compile SIMD wasm, so none of the
 *   shipped WASM binaries can decode.
 */
export type MediaEngineSupport =
  | "checking"
  | "ready"
  | "single-threaded"
  | "no-simd";

/** Whether the editor can initialize and edit/export media in this browser. */
export function isMediaEngineReady(support: MediaEngineSupport): boolean {
  return support === "ready" || support === "single-threaded";
}

let warnedCompatibilityMode = false;

/** Pure capability probe (exported for unit tests). */
export function detectMediaEngineSupport(): Exclude<
  MediaEngineSupport,
  "checking"
> {
  const caps = detectRuntimeCapabilities();
  if (!caps.wasmSimd || caps.mode === "unsupported") return "no-simd";
  if (caps.mode !== "max-performance") {
    if (!warnedCompatibilityMode) {
      warnedCompatibilityMode = true;
      console.warn(
        `[HotScript] Compatibility mode (${caps.reason}): running with single-threaded processing. ` +
          "Editing and exports remain available, though some operations may take longer."
      );
    }
    return "single-threaded";
  }
  return "ready";
}

// Module-level store: support is a property of the page and the machine, not of
// any component, and it only ever moves from "checking" to a settled value once.
let state: MediaEngineSupport = "checking";
const listeners = new Set<() => void>();
let watching = false;

function emit(next: MediaEngineSupport) {
  if (state === next) return;
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!watching) {
    watching = true;
    // Isolation is decided by the response headers of the document itself and
    // SIMD by the engine, so both are already settled by the time any component
    // mounts — there is nothing to poll for or wait on.
    emit(detectMediaEngineSupport());
  }
  return () => listeners.delete(listener);
}

/**
 * Reports the browser's media engine capability mode.
 *
 * When COOP/COEP headers are present (`window.crossOriginIsolated === true` and
 * `SharedArrayBuffer` is defined), returns `"ready"` for full multi-threaded
 * performance. Without them, returns `"single-threaded"` rather than blocking
 * the editor so HotScript works in any modern browser with Wasm SIMD.
 */
export function useMediaEngineSupport(): MediaEngineSupport {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => "checking" as MediaEngineSupport
  );
}
