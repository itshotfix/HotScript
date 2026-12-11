# Cross-Origin Isolation & `SharedArrayBuffer` Compatibility

HotScript runs entirely on-device in any modern browser with WebAssembly SIMD (Chrome 91+, Edge 91+, Firefox 89+, Safari 16.4+), **with or without** `SharedArrayBuffer` / cross-origin isolation.

## Two Runtime Modes

HotScript checks `window.crossOriginIsolated` (and `self.crossOriginIsolated` inside Web Workers) alongside `typeof SharedArrayBuffer !== "undefined"` via `canUseSharedArrayBuffer()` in `lib/wasmFeatures.ts`.

| Capability Mode | Condition | `ffmpeg.wasm` Audio Extraction | `ffmpeg.wasm` Export | `onnxruntime-web` Browser ASR | Editing / Timeline / Undo / Redo |
| --- | --- | --- | --- | --- | --- |
| **Max Performance Mode** (`"ready"`) | `crossOriginIsolated === true` and `SharedArrayBuffer` available | Multi-threaded `@ffmpeg/core-mt` (`/vendor/ffmpeg`) with automatic fallback to `@ffmpeg/core` | Single-threaded growable `@ffmpeg/core` (`/vendor/ffmpeg-st`, up to 2 GiB) | Multi-threaded WASM pthreads (or WebGPU when supported) | Full support |
| **Compatibility Mode** (`"single-threaded"`) | `crossOriginIsolated === false` or `SharedArrayBuffer` unavailable | Single-threaded `@ffmpeg/core` (`/vendor/ffmpeg-st`, `ArrayBuffer`-backed WASM heap) | Single-threaded growable `@ffmpeg/core` (`/vendor/ffmpeg-st`, up to 2 GiB) | Single-threaded WASM (`numThreads = 1`, or WebGPU when supported) | Full support |

### Performance vs. Compatibility Trade-off

- **Broad Compatibility (no special headers required):** When HotScript is opened on a plain HTTP LAN address, a static host that cannot set custom response headers (e.g., GitHub Pages or raw S3 buckets), an embedded `<iframe>`, or a browser profile with `SharedArrayBuffer` disabled, the editor initializes normally in `"single-threaded"` compatibility mode. All transcript editing, word-boundary adjustments, splits, trims, filler/duplicate cleanup, undo/redo, NLE timeline exports, and MP4/WebM/M4A/MP3/WAV media exports work identically. Only CPU-bound browser audio extraction and WASM transcription run on a single thread instead of multiple pthreads.
- **Max Performance (COOP/COEP over HTTPS):** Serving the page over HTTPS (or `http://localhost`) with Cross-Origin Isolation headers unlocks `SharedArrayBuffer`, allowing `@ffmpeg/core-mt` and `onnxruntime-web` to parallelize decoding and WASM inference across CPU cores.

## Enabling Max Performance Mode in Production (HTTPS)

Browsers only grant `window.crossOriginIsolated === true` when **both** conditions hold:

1. The top-level document is served in a **Secure Context** (`https://` in production, `http://localhost` in development, or Electron's privileged `app://` scheme).
2. The document response includes:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

> **Why `require-corp` instead of `credentialless`?** Safari / WebKit does not implement `Cross-Origin-Embedder-Policy: credentialless` and treats it as `unsafe-none`, leaving `window.crossOriginIsolated === false`. All HotScript static assets (JS chunks, `/vendor/ffmpeg*`, `/vendor/ort*`, workers, scaffolds, images) are served same-origin with `Cross-Origin-Resource-Policy: same-origin`, and Hugging Face model weight downloads use `mode: "cors"` fetches which satisfy `require-corp`.

### Built-in Configurations

- **Next.js (`next dev` / `next start`):** Configured in `next.config.ts` via `headers()`. To test non-isolated Compatibility Mode locally, start the server with `DISABLE_COOP_COEP=1`:
  ```bash
  DISABLE_COOP_COEP=1 npm run start
  ```
- **Vercel (`vercel.json`):** Configured automatically for all routes (`/(.*)`).
- **Electron (`electron/main.ts`):** Configured on the privileged `app://` protocol handler.

### Example Reverse-Proxy / Static Host Headers (Nginx)

If self-hosting the static export (`npm run export:web`) behind Nginx over HTTPS:

```nginx
add_header Cross-Origin-Opener-Policy "same-origin" always;
add_header Cross-Origin-Embedder-Policy "require-corp" always;
add_header Cross-Origin-Resource-Policy "same-origin" always;
```

If your host does not allow custom headers, you can deploy the `out/` static bundle as-is — HotScript will automatically detect `window.crossOriginIsolated === false` and run in single-threaded Compatibility Mode without errors.
