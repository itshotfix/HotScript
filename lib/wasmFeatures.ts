/**
 * WebAssembly capabilities used by the media and transcription pipeline.
 *
 * - **Wasm SIMD (`hasWasmSimd`) — required:** Every wasm binary the app ships is
 *   built with `-msimd128` — both ffmpeg cores (`@ffmpeg/core-mt` and the
 *   single-threaded `@ffmpeg/core`, whose `target_features` sections both list
 *   `+simd128`) and `onnxruntime-web`. All modern browsers (Chrome 91+, Edge 91+,
 *   Firefox 89+, Safari 16.4+) support Wasm SIMD without special headers.
 * - **Cross-origin isolation + `SharedArrayBuffer` (`canUseSharedArrayBuffer`) —
 *   optional (performance acceleration only):** Multi-threaded `@ffmpeg/core-mt`
 *   and multi-threaded `onnxruntime-web` pthreads require a cross-origin-isolated
 *   context (`crossOriginIsolated === true` via COOP/COEP headers). When absent,
 *   HotScript falls back to single-threaded `@ffmpeg/core` (non-shared growable
 *   memory) and single-threaded `onnxruntime-web` (`numThreads = 1`).
 */

/**
 * A minimal module declaring one function that returns `v128` (type byte
 * `0x7b`) and splats an `i32` into it. Neither the signature nor the body
 * decodes without SIMD, so validation alone settles the question. Byte-for-byte
 * the module `wasm-feature-detect` probes with.
 */
const SIMD_PROBE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00,
  0x01, 0x7b, 0x03, 0x02, 0x01, 0x00, 0x0a, 0x0a, 0x01, 0x08, 0x00, 0x41, 0x00,
  0xfd, 0x0f, 0xfd, 0x62, 0x0b,
]);

let cached: boolean | null = null;

/**
 * Whether this engine can compile SIMD wasm.
 *
 * Support is a property of the CPU, not just the browser version: V8 turns Wasm
 * SIMD off on x64 unless the hardware reports SSE4.1, which the older
 * Windows-on-ARM x64 emulators do not. So a current Edge on a Snapdragon
 * machine running the x64 build fails here even though the same browser is fine
 * natively.
 *
 * Checked with `validate` rather than `compile` because the "Wasm SIMD
 * unsupported" error comes out of the decoder, which both share — and because
 * `validate` is synchronous, so the UI can gate on it without a loading state.
 */
export function hasWasmSimd(): boolean {
  if (cached !== null) return cached;
  try {
    cached = WebAssembly.validate(SIMD_PROBE);
  } catch {
    // No WebAssembly at all.
    cached = false;
  }
  return cached;
}

/**
 * Whether the current execution context is a Secure Context (HTTPS, localhost,
 * or Electron `app://`). Browsers only expose `crossOriginIsolated` and
 * `SharedArrayBuffer` inside secure contexts.
 */
export function isSecureContextEnv(): boolean {
  if (typeof window !== "undefined" && typeof window.isSecureContext === "boolean") {
    return window.isSecureContext;
  }
  const globalSecure = (globalThis as { isSecureContext?: unknown }).isSecureContext;
  if (typeof globalSecure === "boolean") {
    return globalSecure;
  }
  return isCrossOriginIsolated();
}

/**
 * Whether the current execution context is cross-origin isolated.
 *
 * Uses `window.crossOriginIsolated` on the main thread and
 * `globalThis.crossOriginIsolated` in Web Workers / test runtimes.
 */
export function isCrossOriginIsolated(): boolean {
  if (typeof window !== "undefined") {
    return Boolean(window.crossOriginIsolated);
  }
  return Boolean(globalThis.crossOriginIsolated);
}

/** Whether `SharedArrayBuffer` is exposed in the current global scope. */
export function hasSharedArrayBuffer(): boolean {
  return typeof SharedArrayBuffer !== "undefined";
}

/** Whether Web Workers (`Worker`) are supported in the current environment. */
export function hasWorkerSupport(): boolean {
  return typeof Worker !== "undefined";
}

/**
 * Whether multi-threaded WebAssembly (Emscripten pthreads over
 * `SharedArrayBuffer`) can run in the current context.
 *
 * Never assumes `SharedArrayBuffer` exists or that its presence alone proves
 * isolation: checks secure context, `crossOriginIsolated` (`COOP: same-origin`
 * + `COEP: require-corp`), and `typeof SharedArrayBuffer`. When false, callers
 * fall back to single-threaded WASM (`@ffmpeg/core` and `onnxruntime-web`
 * with `numThreads = 1`).
 */
export function canUseSharedArrayBuffer(): boolean {
  return (
    isSecureContextEnv() && isCrossOriginIsolated() && hasSharedArrayBuffer()
  );
}

export type RuntimeMode = "max-performance" | "compatibility" | "unsupported";

export type RuntimeCapabilityReason =
  | "ok"
  | "no-wasm-simd"
  | "not-secure-context"
  | "not-cross-origin-isolated"
  | "no-shared-array-buffer"
  | "no-worker";

export interface RuntimeCapabilities {
  secureContext: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  wasmSimd: boolean;
  worker: boolean;
  mode: RuntimeMode;
  reason: RuntimeCapabilityReason;
}

/**
 * Inspect all runtime capabilities needed to choose between multi-threaded
 * maximum-performance mode and single-threaded compatibility mode.
 */
export function detectRuntimeCapabilities(): RuntimeCapabilities {
  const secureContext = isSecureContextEnv();
  const crossOriginIsolated = isCrossOriginIsolated();
  const sharedArrayBuffer = hasSharedArrayBuffer();
  const wasmSimd = hasWasmSimd();
  const worker = hasWorkerSupport();

  let mode: RuntimeMode = "max-performance";
  let reason: RuntimeCapabilityReason = "ok";

  if (!wasmSimd) {
    mode = "unsupported";
    reason = "no-wasm-simd";
  } else if (!secureContext) {
    mode = "compatibility";
    reason = "not-secure-context";
  } else if (!crossOriginIsolated) {
    mode = "compatibility";
    reason = "not-cross-origin-isolated";
  } else if (!sharedArrayBuffer) {
    mode = "compatibility";
    reason = "no-shared-array-buffer";
  } else if (!worker) {
    mode = "compatibility";
    reason = "no-worker";
  }

  return {
    secureContext,
    crossOriginIsolated,
    sharedArrayBuffer,
    wasmSimd,
    worker,
    mode,
    reason,
  };
}
