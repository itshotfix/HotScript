/**
 * Unit checks for `SharedArrayBuffer` / `crossOriginIsolated` feature detection
 * and single-threaded fallback selection across all runtime permutations.
 *
 * Run: npx tsx tests/sab-fallback-test.ts
 */
import {
  canUseSharedArrayBuffer,
  detectRuntimeCapabilities,
  hasSharedArrayBuffer,
  hasWasmSimd,
  hasWorkerSupport,
  isCrossOriginIsolated,
  isSecureContextEnv,
} from "../lib/wasmFeatures";
import {
  detectMediaEngineSupport,
  isMediaEngineReady,
} from "../hooks/useMediaEngineSupport";
import {
  exportCoreKind,
  preferredExtractCoreKind,
  resolveFFmpegCoreKind,
} from "../lib/ffmpeg";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

type EnvOptions = {
  crossOriginIsolated: boolean | undefined;
  sab: typeof SharedArrayBuffer | undefined;
  windowCrossOriginIsolated?: boolean | undefined;
  isSecureContext?: boolean | undefined;
  worker?: unknown;
};

function withMockIsolation<T>(opts: EnvOptions, fn: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const hadIsolated = Object.prototype.hasOwnProperty.call(g, "crossOriginIsolated");
  const prevIsolated = g.crossOriginIsolated;
  const hadSab = Object.prototype.hasOwnProperty.call(g, "SharedArrayBuffer");
  const prevSab = g.SharedArrayBuffer;
  const hadWindow = Object.prototype.hasOwnProperty.call(g, "window");
  const prevWindow = g.window;
  const hadWorker = Object.prototype.hasOwnProperty.call(g, "Worker");
  const prevWorker = g.Worker;
  const hadSecure = Object.prototype.hasOwnProperty.call(g, "isSecureContext");
  const prevSecure = g.isSecureContext;

  try {
    Object.defineProperty(g, "crossOriginIsolated", {
      value: opts.crossOriginIsolated,
      configurable: true,
      writable: true,
    });
    if (opts.sab === undefined) {
      // Simulate a non-isolated browser where SharedArrayBuffer is not exposed.
      delete g.SharedArrayBuffer;
    } else {
      Object.defineProperty(g, "SharedArrayBuffer", {
        value: opts.sab,
        configurable: true,
        writable: true,
      });
    }
    if ("isSecureContext" in opts) {
      Object.defineProperty(g, "isSecureContext", {
        value: opts.isSecureContext,
        configurable: true,
        writable: true,
      });
    }
    if ("worker" in opts) {
      if (opts.worker === undefined) {
        delete g.Worker;
      } else {
        Object.defineProperty(g, "Worker", {
          value: opts.worker,
          configurable: true,
          writable: true,
        });
      }
    }
    if ("windowCrossOriginIsolated" in opts || "isSecureContext" in opts) {
      const winObj: Record<string, unknown> = {};
      if ("windowCrossOriginIsolated" in opts) {
        winObj.crossOriginIsolated = opts.windowCrossOriginIsolated;
      }
      if ("isSecureContext" in opts) {
        winObj.isSecureContext = opts.isSecureContext;
      }
      Object.defineProperty(g, "window", {
        value: winObj,
        configurable: true,
        writable: true,
      });
    }
    return fn();
  } finally {
    if (hadIsolated) {
      Object.defineProperty(g, "crossOriginIsolated", {
        value: prevIsolated,
        configurable: true,
        writable: true,
      });
    } else {
      delete g.crossOriginIsolated;
    }
    if (hadSab) {
      Object.defineProperty(g, "SharedArrayBuffer", {
        value: prevSab,
        configurable: true,
        writable: true,
      });
    } else {
      delete g.SharedArrayBuffer;
    }
    if (hadWindow) {
      Object.defineProperty(g, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    } else {
      delete g.window;
    }
    if (hadWorker) {
      Object.defineProperty(g, "Worker", {
        value: prevWorker,
        configurable: true,
        writable: true,
      });
    } else {
      delete g.Worker;
    }
    if (hadSecure) {
      Object.defineProperty(g, "isSecureContext", {
        value: prevSecure,
        configurable: true,
        writable: true,
      });
    } else {
      delete g.isSecureContext;
    }
  }
}

function main() {
  assert(hasWasmSimd(), "Node V8 supports WebAssembly SIMD");
  const realSab = globalThis.SharedArrayBuffer;
  assert(typeof realSab === "function", "Node exposes SharedArrayBuffer");
  const fakeWorker = function MockWorker() {};

  // 1. Standard non-isolated browser (no COOP/COEP, no SharedArrayBuffer)
  withMockIsolation(
    {
      crossOriginIsolated: false,
      sab: undefined,
      windowCrossOriginIsolated: false,
      isSecureContext: true,
      worker: fakeWorker,
    },
    () => {
      assert(!isCrossOriginIsolated(), "window.crossOriginIsolated=false detected");
      assert(isSecureContextEnv(), "secureContext=true detected");
      assert(!hasSharedArrayBuffer(), "SAB absent");
      assert(hasWorkerSupport(), "Worker present");
      assert(!canUseSharedArrayBuffer(), "SAB disabled when not isolated");
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "compatibility" && caps.reason === "not-cross-origin-isolated",
        `expected compatibility/not-cross-origin-isolated, got ${caps.mode}/${caps.reason}`
      );
      const support = detectMediaEngineSupport();
      assert(
        support === "single-threaded",
        `expected "single-threaded" without SAB, got "${support}"`
      );
      assert(
        isMediaEngineReady(support),
        "editor remains ready in single-threaded compatibility mode"
      );
      assert(
        preferredExtractCoreKind() === "st",
        "audio extraction selects single-threaded @ffmpeg/core"
      );
      assert(
        resolveFFmpegCoreKind("mt") === "st",
        "mt request resolves to st without SAB"
      );
      assert(exportCoreKind() === "st", "export stays on st");
    }
  );

  // 2. Non-isolated context that still exposes SharedArrayBuffer constructor
  //    (proves SAB alone does NOT imply cross-origin isolation)
  withMockIsolation(
    {
      crossOriginIsolated: false,
      sab: realSab,
      windowCrossOriginIsolated: false,
      isSecureContext: true,
      worker: fakeWorker,
    },
    () => {
      assert(!isCrossOriginIsolated(), "not cross-origin isolated");
      assert(
        !canUseSharedArrayBuffer(),
        "must require crossOriginIsolated even if SAB constructor is present"
      );
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "compatibility" && caps.reason === "not-cross-origin-isolated",
        `expected compatibility/not-cross-origin-isolated, got ${caps.mode}/${caps.reason}`
      );
      assert(
        detectMediaEngineSupport() === "single-threaded",
        "falls back to single-threaded when crossOriginIsolated is false"
      );
      assert(resolveFFmpegCoreKind("mt") === "st", "downgrades mt -> st");
    }
  );

  // 3. Plain HTTP LAN origin (not a Secure Context)
  withMockIsolation(
    {
      crossOriginIsolated: false,
      sab: undefined,
      windowCrossOriginIsolated: false,
      isSecureContext: false,
      worker: fakeWorker,
    },
    () => {
      assert(!isSecureContextEnv(), "not a secure context");
      assert(!canUseSharedArrayBuffer(), "SAB disabled outside secure context");
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "compatibility" && caps.reason === "not-secure-context",
        `expected compatibility/not-secure-context, got ${caps.mode}/${caps.reason}`
      );
      assert(
        detectMediaEngineSupport() === "single-threaded",
        "falls back to single-threaded outside secure context"
      );
    }
  );

  // 4. crossOriginIsolated=true, but browser disabled SharedArrayBuffer via policy/flags
  withMockIsolation(
    {
      crossOriginIsolated: true,
      sab: undefined,
      windowCrossOriginIsolated: true,
      isSecureContext: true,
      worker: fakeWorker,
    },
    () => {
      assert(isCrossOriginIsolated(), "window.crossOriginIsolated=true");
      assert(
        !canUseSharedArrayBuffer(),
        "must not assume SAB exists when constructor is undefined"
      );
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "compatibility" && caps.reason === "no-shared-array-buffer",
        `expected compatibility/no-shared-array-buffer, got ${caps.mode}/${caps.reason}`
      );
      assert(
        detectMediaEngineSupport() === "single-threaded",
        "falls back to single-threaded when SAB is missing"
      );
      assert(resolveFFmpegCoreKind("mt") === "st", "downgrades mt -> st");
    }
  );

  // 5. crossOriginIsolated=true + SAB present, but Worker unavailable
  withMockIsolation(
    {
      crossOriginIsolated: true,
      sab: realSab,
      windowCrossOriginIsolated: true,
      isSecureContext: true,
      worker: undefined,
    },
    () => {
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "compatibility" && caps.reason === "no-worker",
        `expected compatibility/no-worker, got ${caps.mode}/${caps.reason}`
      );
      assert(
        detectMediaEngineSupport() === "single-threaded",
        "falls back to single-threaded when Worker is unavailable"
      );
    }
  );

  // 6. Max Performance Mode: Secure context + COOP/COEP active + SAB + Worker
  withMockIsolation(
    {
      crossOriginIsolated: true,
      sab: realSab,
      windowCrossOriginIsolated: true,
      isSecureContext: true,
      worker: fakeWorker,
    },
    () => {
      assert(isSecureContextEnv(), "secureContext=true");
      assert(isCrossOriginIsolated(), "crossOriginIsolated=true");
      assert(canUseSharedArrayBuffer(), "SAB enabled in isolated context");
      const caps = detectRuntimeCapabilities();
      assert(
        caps.mode === "max-performance" && caps.reason === "ok",
        `expected max-performance/ok, got ${caps.mode}/${caps.reason}`
      );
      const support = detectMediaEngineSupport();
      assert(
        support === "ready",
        `expected "ready" in isolated mode, got "${support}"`
      );
      assert(isMediaEngineReady(support), "editor is ready in isolated mode");
      assert(
        preferredExtractCoreKind() === "mt",
        "audio extraction prefers multi-threaded @ffmpeg/core-mt when isolated"
      );
      assert(
        resolveFFmpegCoreKind("mt") === "mt",
        "mt request stays mt when isolated"
      );
      assert(
        resolveFFmpegCoreKind("st") === "st",
        "st request stays st when isolated"
      );
    }
  );

  // 7. Readiness guard states
  assert(!isMediaEngineReady("checking"), "checking is not ready");
  assert(!isMediaEngineReady("no-simd"), "no-simd is not ready");

  console.log("ALL SAB FALLBACK UNIT TESTS PASSED");
}

main();
