/**
 * End-to-end headless browser verification of HotScript in BOTH:
 *   1. Compatibility Mode (WITHOUT COOP/COEP headers — `window.crossOriginIsolated === false`,
 *      `typeof SharedArrayBuffer === "undefined"`): single-threaded `@ffmpeg/core` fallback.
 *   2. Max Performance Mode (WITH COOP/COEP/CORP headers from `next.config.ts` —
 *      `window.crossOriginIsolated === true`, `typeof SharedArrayBuffer === "function"`):
 *      multi-threaded `@ffmpeg/core-mt` enabled.
 *
 * Uses zero external npm dependencies: runs `next start` against the production
 * Next.js build (plus a local HTTP proxy that strips COOP/COEP to simulate a
 * non-isolated host) and drives headless Chromium via Chrome DevTools Protocol.
 *
 * Run: npx tsx tests/browser-isolation-e2e-test.ts
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

const ROOT = join(import.meta.dirname, "..");

function findChromeExecutable(): string | null {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) {
    return process.env.CHROME_BIN;
  }
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate ephemeral port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function ensureProductionBuild(): void {
  if (
    process.env.FORCE_BUILD !== "1" &&
    existsSync(join(ROOT, ".next", "BUILD_ID"))
  ) {
    return;
  }
  console.log("[e2e] Building production Next.js bundle (next build --webpack)…");
  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const res = spawnSync(process.execPath, [nextBin, "build", "--webpack"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  assert(res.status === 0, "next build --webpack failed");
}

async function startNextServer(): Promise<{
  proc: ChildProcess;
  url: string;
  port: number;
}> {
  const port = await getFreePort();
  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const proc = spawn(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  let logs = "";
  proc.stdout?.on("data", (d: Buffer) => (logs += d.toString("utf8")));
  proc.stderr?.on("data", (d: Buffer) => (logs += d.toString("utf8")));

  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return { proc, url, port };
    } catch {
      // Still starting.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  proc.kill("SIGTERM");
  throw new Error(`Timed out starting next start on ${url}:\n${logs}`);
}

/**
 * Reverse-proxy to `upstreamPort` that strips COOP/COEP/CORP headers so Chrome
 * loads the exact same Next.js app in a non-cross-origin-isolated context
 * (`window.crossOriginIsolated === false`, `SharedArrayBuffer === undefined`).
 */
function startStrippingProxy(upstreamPort: number): Promise<{
  server: Server;
  url: string;
}> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const upstreamReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: upstreamPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${upstreamPort}` },
        },
        (upstreamRes) => {
          const filtered: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue;
            const lower = k.toLowerCase();
            if (
              lower === "cross-origin-opener-policy" ||
              lower === "cross-origin-embedder-policy" ||
              lower === "cross-origin-resource-policy"
            ) {
              continue;
            }
            filtered[k] = v;
          }
          res.writeHead(upstreamRes.statusCode ?? 200, filtered);
          upstreamRes.pipe(res);
        }
      );
      upstreamReq.on("error", (err) => {
        res.writeHead(502).end(String(err));
      });
      req.pipe(upstreamReq);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected proxy address"));
        return;
      }
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

/** Synthesize a deterministic 3-second test video (MP4) or fallback WAV + SRT. */
function buildTestFixtures(dir: string): {
  mediaPath: string;
  isVideo: boolean;
  srtPath: string;
} {
  const srtPath = join(dir, "sample.srt");
  writeFileSync(
    srtPath,
    [
      "1",
      "00:00:00,100 --> 00:00:00,700",
      "Hello",
      "",
      "2",
      "00:00:00,800 --> 00:00:01,200",
      "um",
      "",
      "3",
      "00:00:01,300 --> 00:00:01,900",
      "beautiful",
      "",
      "4",
      "00:00:02,000 --> 00:00:02,800",
      "world",
      "",
    ].join("\n"),
    "utf8"
  );

  const mp4Path = join(dir, "sample.mp4");
  const ffmpegProbe = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=navy:s=320x180:r=24:d=3",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=16000:duration=3",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "ultrafast",
      "-c:a",
      "aac",
      "-shortest",
      mp4Path,
    ],
    { stdio: "ignore" }
  );
  if (ffmpegProbe.status === 0 && existsSync(mp4Path)) {
    return { mediaPath: mp4Path, isVideo: true, srtPath };
  }

  // Pure-JS 16 kHz mono PCM16 WAV fallback when system ffmpeg is absent.
  const wavPath = join(dir, "sample.wav");
  const sampleRate = 16000;
  const numSamples = sampleRate * 3;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buf);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + numSamples * 2, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, numSamples * 2, true);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25;
    view.setInt16(44 + i * 2, Math.round(sample * 32767), true);
  }
  writeFileSync(wavPath, Buffer.from(buf));
  return { mediaPath: wavPath, isVideo: false, srtPath };
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  public pageErrors: string[] = [];
  public consoleWarnings: string[] = [];
  public blockedRequests: Array<{ errorText?: string; blockedReason?: string }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message ?? "CDP error"));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails as
          | { text?: string; exception?: { description?: string } }
          | undefined;
        this.pageErrors.push(
          details?.exception?.description ?? details?.text ?? "Unknown page exception"
        );
      } else if (msg.method === "Runtime.consoleAPICalled") {
        const type = msg.params?.type;
        const args = (msg.params?.args as Array<{ value?: unknown; description?: string }>) ?? [];
        const text = args
          .map((a) => (a.value !== undefined ? String(a.value) : a.description ?? ""))
          .join(" ");
        if (type === "warning") this.consoleWarnings.push(text);
      } else if (msg.method === "Network.loadingFailed") {
        const blockedReason = msg.params?.blockedReason as string | undefined;
        const errorText = msg.params?.errorText as string | undefined;
        if (blockedReason) {
          this.blockedRequests.push({ blockedReason, errorText });
        }
      }
    });
  }

  static async connect(wsUrl: string): Promise<CdpSession> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", (e) => reject(new Error(String(e))), {
        once: true,
      });
    });
    const session = new CdpSession(ws);
    await session.send("Page.enable");
    await session.send("Runtime.enable");
    await session.send("DOM.enable");
    await session.send("Network.enable");
    return session;
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T>(expression: string): Promise<T> {
    const res = await this.send<{
      result: { value?: T; subtype?: string; description?: string };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          "Evaluation failed"
      );
    }
    return res.result.value as T;
  }

  async waitFor<T>(
    description: string,
    expression: string,
    timeoutMs = 60_000
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let lastErr: unknown = null;
    while (Date.now() < deadline) {
      try {
        const value = await this.eval<T | false | null | undefined>(expression);
        if (value) return value;
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(
      `Timed out waiting for ${description}${
        lastErr ? ` (last error: ${String(lastErr)})` : ""
      }${
        this.pageErrors.length > 0
          ? `\nPage errors:\n${this.pageErrors.join("\n")}`
          : ""
      }`
    );
  }

  async setFileInput(selector: string, filePath: string): Promise<void> {
    const doc = await this.send<{ root: { nodeId: number } }>("DOM.getDocument", {
      depth: -1,
    });
    const found = await this.send<{ nodeId: number }>("DOM.querySelector", {
      nodeId: doc.root.nodeId,
      selector,
    });
    assert(found.nodeId > 0, `Could not find file input matching ${selector}`);
    await this.send("DOM.setFileInputFiles", {
      nodeId: found.nodeId,
      files: [filePath],
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore close errors.
    }
  }
}

async function launchHeadlessChrome(userDataDir: string): Promise<{
  proc: ChildProcess;
  debugPort: number;
}> {
  const chromeBin = findChromeExecutable();
  assert(chromeBin, "No Chrome/Chromium binary found for browser E2E test");

  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--autoplay-policy=no-user-gesture-required",
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  const wsEndpoint = await new Promise<string>((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(
      () => reject(new Error(`Timed out launching Chrome:\n${stderr}`)),
      15_000
    );
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const parsed = new URL(wsEndpoint);
  return { proc, debugPort: Number(parsed.port) };
}

async function openNewPageSession(
  debugPort: number,
  targetUrl: string
): Promise<CdpSession> {
  const res = await fetch(
    `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(targetUrl)}`,
    { method: "PUT" }
  );
  assert(res.ok, `Failed to open new Chrome tab (${res.status})`);
  const target = (await res.json()) as { webSocketDebuggerUrl: string };
  return CdpSession.connect(target.webSocketDebuggerUrl);
}

async function verifyModeScenario(opts: {
  debugPort: number;
  baseUrl: string;
  expectIsolated: boolean;
  fixtures: { mediaPath: string; isVideo: boolean; srtPath: string };
}): Promise<void> {
  const label = opts.expectIsolated
    ? "isolated (WITH COOP/COEP)"
    : "non-isolated (WITHOUT COOP/COEP)";
  console.log(`[e2e] Running scenario: ${label} at ${opts.baseUrl}`);

  // Verify HTTP headers directly first.
  const headRes = await fetch(opts.baseUrl);
  assert(headRes.ok, `${label}: HTTP 200 on root`);
  if (opts.expectIsolated) {
    assert(
      headRes.headers.get("cross-origin-opener-policy") === "same-origin",
      `${label}: expected COOP: same-origin`
    );
    assert(
      headRes.headers.get("cross-origin-embedder-policy") === "require-corp",
      `${label}: expected COEP: require-corp`
    );
    assert(
      headRes.headers.get("cross-origin-resource-policy") === "same-origin",
      `${label}: expected CORP: same-origin`
    );
  } else {
    assert(
      headRes.headers.get("cross-origin-opener-policy") === null,
      `${label}: expected no COOP header`
    );
    assert(
      headRes.headers.get("cross-origin-embedder-policy") === null,
      `${label}: expected no COEP header`
    );
  }

  const session = await openNewPageSession(opts.debugPort, opts.baseUrl);
  try {
    // Wait for UploadScreen to settle and render the media file input.
    const uploadState = await session.waitFor<{
      secureContext: boolean;
      crossOriginIsolated: boolean;
      hasSab: boolean;
      webAssembly: string;
      worker: string;
      hardwareConcurrency: number;
      inputDisabled: boolean;
      hasUnsupportedError: boolean;
      hasCompatNotice: boolean;
      compatNoticeText: string | null;
    }>(
      `${label}: UploadScreen ready`,
      `(() => {
        const mediaInput = document.querySelector('input[type="file"][accept*="video"]');
        if (!mediaInput || mediaInput.disabled) return false;
        const bodyText = document.body?.innerText ?? "";
        const noticeEl = document.querySelector('[data-testid="compatibility-mode-notice"]');
        return {
          secureContext: Boolean(window.isSecureContext),
          crossOriginIsolated: Boolean(window.crossOriginIsolated),
          hasSab: typeof SharedArrayBuffer !== "undefined",
          webAssembly: typeof WebAssembly,
          worker: typeof Worker,
          hardwareConcurrency: navigator.hardwareConcurrency || 0,
          inputDisabled: mediaInput.disabled,
          hasUnsupportedError: bodyText.includes("This browser can't run the editor"),
          hasCompatNotice: Boolean(noticeEl),
          compatNoticeText: noticeEl ? noticeEl.textContent?.trim() ?? null : null,
        };
      })()`
    );

    // Verify Web Worker inherits the exact same isolation and SAB availability.
    const workerDiag = await session.eval<{
      crossOriginIsolated: boolean;
      sharedArrayBuffer: string;
    }>(`(async () => {
      const blob = new Blob(
        ["postMessage({ crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer })"],
        { type: "text/javascript" }
      );
      const url = URL.createObjectURL(blob);
      const w = new Worker(url);
      try {
        return await new Promise((resolve, reject) => {
          w.onmessage = (e) => resolve(e.data);
          w.onerror = (e) => reject(new Error(e.message));
          setTimeout(() => reject(new Error("Worker diag timeout")), 3000);
        });
      } finally {
        w.terminate();
        URL.revokeObjectURL(url);
      }
    })()`);

    assert(uploadState.secureContext === true, `${label}: expected secureContext=true`);
    assert(
      uploadState.crossOriginIsolated === opts.expectIsolated,
      `${label}: expected window.crossOriginIsolated=${opts.expectIsolated}, got ${uploadState.crossOriginIsolated}`
    );
    assert(
      uploadState.hasSab === opts.expectIsolated,
      `${label}: expected SharedArrayBuffer=${opts.expectIsolated}, got ${uploadState.hasSab}`
    );
    assert(
      uploadState.webAssembly === "object" && uploadState.worker === "function",
      `${label}: expected WebAssembly and Worker support`
    );
    assert(
      workerDiag.crossOriginIsolated === opts.expectIsolated,
      `${label}: expected worker.crossOriginIsolated=${opts.expectIsolated}, got ${workerDiag.crossOriginIsolated}`
    );
    assert(
      (workerDiag.sharedArrayBuffer === "function") === opts.expectIsolated,
      `${label}: expected worker SharedArrayBuffer=${opts.expectIsolated}, got ${workerDiag.sharedArrayBuffer}`
    );
    assert(!uploadState.inputDisabled, `${label}: upload input must be enabled`);
    assert(
      !uploadState.hasUnsupportedError,
      `${label}: must NOT display "This browser can't run the editor"`
    );
    assert(
      uploadState.hasCompatNotice === !opts.expectIsolated,
      `${label}: compatibility notice visibility mismatch (${uploadState.hasCompatNotice})`
    );

    if (!opts.expectIsolated) {
      const expectedCopy =
        "Compatibility mode: HotScript is running with single-threaded processing. Editing is available, but some operations may take longer.";
      assert(
        uploadState.compatNoticeText === expectedCopy,
        `${label}: unexpected compatibility notice copy: ${uploadState.compatNoticeText}`
      );
      assert(
        session.consoleWarnings.some((w) => w.includes("Compatibility mode")),
        `${label}: expected console warning explaining single-threaded compatibility mode`
      );

      // Verify dismissal works and persists across reloads.
      await session.eval(
        `document.querySelector('[data-testid="dismiss-compatibility-notice"]').click()`
      );
      await session.waitFor(
        `${label}: compatibility notice dismissed`,
        `!document.querySelector('[data-testid="compatibility-mode-notice"]')`
      );
      await session.send("Page.reload", {});
      await session.waitFor(
        `${label}: UploadScreen ready after reload`,
        `(() => {
          const mediaInput = document.querySelector('input[type="file"][accept*="video"]');
          return Boolean(mediaInput && !mediaInput.disabled);
        })()`
      );
      const noticeAfterReload = await session.eval<boolean>(
        `Boolean(document.querySelector('[data-testid="compatibility-mode-notice"]'))`
      );
      assert(
        !noticeAfterReload,
        `${label}: dismissed compatibility notice must stay dismissed after reload`
      );
    }

    // Step 1: Attach SRT transcript via ImportTranscriptOption's file input.
    await session.setFileInput('input[type="file"][accept*=".srt"]', opts.fixtures.srtPath);
    await session.waitFor(
      `${label}: SRT parsed and selected`,
      `document.body.innerText.includes("sample.srt")`
    );

    // Step 2: Attach media file via UploadScreen's media input.
    // This triggers real ffmpeg.wasm audio extraction (`@ffmpeg/core` in non-isolated
    // mode, `@ffmpeg/core-mt` in isolated mode) and transitions into the Editor!
    const extractStartedAt = Date.now();
    await session.setFileInput(
      'input[type="file"][accept*="video"]',
      opts.fixtures.mediaPath
    );

    await session.waitFor(
      `${label}: Editor ready with imported words`,
      `(() => {
        const wordSpans = document.querySelectorAll('span[data-wid]');
        const exportBtn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Export' && !b.disabled
        );
        return wordSpans.length === 4 && Boolean(exportBtn);
      })()`,
      60_000
    );
    const extractMs = Date.now() - extractStartedAt;

    // Wait for HTMLMediaElement duration metadata so timeline split/export know media length.
    await session.waitFor(
      `${label}: media duration > 0`,
      `(() => {
        const m = document.querySelector('video, audio');
        return Boolean(m && m.duration > 2);
      })()`
    );

    // Step 3: Transcript editing — find the span for "um", select it in
    // TranscriptTextLayer, and press a real CDP Backspace key to cut it!
    const umWid = await session.eval<string>(`(() => {
      const span = Array.from(document.querySelectorAll('span[data-wid]')).find(
        (el) => el.textContent?.trim() === 'um'
      );
      if (!span) throw new Error("Missing word span for 'um'");
      return span.getAttribute('data-wid');
    })()`);

    await session.eval(`(() => {
      const ta = document.querySelector('textarea[aria-label="Transcript text"]');
      if (!ta) throw new Error("Missing TranscriptTextLayer textarea");
      ta.focus();
      const idx = ta.value.indexOf("um");
      if (idx < 0) throw new Error("Could not find 'um' in transcript textarea: " + ta.value);
      ta.setSelectionRange(idx, idx + 2);
      ta.dispatchEvent(new Event("select", { bubbles: true }));
    })()`);

    await session.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8,
    });
    await session.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Backspace",
      code: "Backspace",
      windowsVirtualKeyCode: 8,
      nativeVirtualKeyCode: 8,
    });

    await session.waitFor(
      `${label}: word "um" marked cut`,
      `document.querySelector('span[data-wid="${umWid}"]')?.hasAttribute('data-cut') === true`
    );

    // Step 4: Timeline Split — seek media to 1.95s (between kept "beautiful" and "world") and click Split!
    await session.eval(`(() => {
      const m = document.querySelector('video, audio');
      if (!m) throw new Error("No media element");
      m.currentTime = 1.95;
      m.dispatchEvent(new Event("timeupdate"));
    })()`);

    await session.waitFor(
      `${label}: Split button enabled at 1.95s`,
      `Boolean(document.querySelector('button[title="Split clip at playhead (S)"]:not(:disabled)'))`
    );

    await session.eval(`(() => {
      const splitBtn = document.querySelector('button[title="Split clip at playhead (S)"]:not(:disabled)');
      if (!splitBtn) throw new Error("Split button not found");
      splitBtn.click();
    })()`);

    await session.waitFor(
      `${label}: Split marker rendered between clips`,
      `Boolean(document.querySelector('button[aria-label="Join clips"]'))`
    );

    // Step 5: Undo twice (undo split, then undo word cut) and Redo twice!
    await session.eval(`document.querySelector('button[title^="Undo"]').click()`);
    await session.waitFor(
      `${label}: split undone`,
      `!document.querySelector('button[aria-label="Join clips"]')`
    );

    await session.eval(`document.querySelector('button[title^="Undo"]').click()`);
    await session.waitFor(
      `${label}: word cut undone`,
      `document.querySelector('span[data-wid="${umWid}"]')?.hasAttribute('data-cut') === false`
    );

    await session.eval(`document.querySelector('button[title^="Redo"]').click()`);
    await session.waitFor(
      `${label}: word cut redone`,
      `document.querySelector('span[data-wid="${umWid}"]')?.hasAttribute('data-cut') === true`
    );

    await session.eval(`document.querySelector('button[title^="Redo"]').click()`);
    await session.waitFor(
      `${label}: split redone`,
      `Boolean(document.querySelector('button[aria-label="Join clips"]'))`
    );

    // Step 6: Media Export via ffmpeg.wasm!
    await session.eval(`(() => {
      const exportBtn = Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Export' && !b.disabled
      );
      exportBtn.click();
    })()`);

    const expectedExportLabel = opts.fixtures.isVideo ? "Export MP4" : "Export M4A";
    await session.waitFor(
      `${label}: Export dialog open (${expectedExportLabel})`,
      `(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(
          (b) => b.textContent?.includes(${JSON.stringify(expectedExportLabel)})
        );
        return Boolean(btn);
      })()`
    );

    const exportStartedAt = Date.now();
    await session.eval(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.includes(${JSON.stringify(expectedExportLabel)})
      );
      btn.click();
    })()`);

    const exportedBytes = await session.waitFor<number>(
      `${label}: ffmpeg.wasm export finished with Download link`,
      `(async () => {
        const link = document.querySelector('a[download]');
        if (!link) return false;
        const href = link.getAttribute('href');
        if (!href || !href.startsWith('blob:')) return false;
        const resp = await fetch(href);
        const buf = await resp.arrayBuffer();
        return buf.byteLength > 256 ? buf.byteLength : false;
      })()`,
      90_000
    );
    const exportMs = Date.now() - exportStartedAt;
    const heapMb = await session.eval<number | null>(
      `performance.memory ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : null`
    );

    assert(
      exportedBytes > 256,
      `${label}: expected non-empty exported media blob, got ${exportedBytes} bytes`
    );
    assert(
      session.blockedRequests.length === 0,
      `${label}: unexpected blocked requests: ${JSON.stringify(session.blockedRequests)}`
    );
    assert(
      session.pageErrors.length === 0,
      `${label}: unexpected uncaught page errors:\n${session.pageErrors.join("\n")}`
    );
    if (opts.expectIsolated) {
      assert(
        !session.consoleWarnings.some((w) =>
          w.includes("Multi-threaded ffmpeg core failed to load")
        ),
        `${label}: @ffmpeg/core-mt unexpectedly fell back to single-threaded`
      );
    }

    console.log(
      `[e2e] PASSED ${label}: crossOriginIsolated=${uploadState.crossOriginIsolated}, ` +
        `workerIsolated=${workerDiag.crossOriginIsolated}, hwThreads=${uploadState.hardwareConcurrency}, ` +
        `extractMs=${extractMs}, exportMs=${exportMs}, heapMB=${heapMb ?? "n/a"}, exported=${exportedBytes} bytes`
    );
  } finally {
    session.close();
  }
}

async function main() {
  ensureProductionBuild();
  const tempRoot = mkdtempSync(join(tmpdir(), "hotscript-isolation-e2e-"));
  const fixtures = buildTestFixtures(tempRoot);
  const chromeProfileDir = join(tempRoot, "chrome-profile");

  const [isolated, chrome] = await Promise.all([
    startNextServer(),
    launchHeadlessChrome(chromeProfileDir),
  ]);
  const nonIsolated = await startStrippingProxy(isolated.port);

  try {
    await verifyModeScenario({
      debugPort: chrome.debugPort,
      baseUrl: nonIsolated.url,
      expectIsolated: false,
      fixtures,
    });
    await verifyModeScenario({
      debugPort: chrome.debugPort,
      baseUrl: isolated.url,
      expectIsolated: true,
      fixtures,
    });
    console.log("ALL BROWSER ISOLATION E2E TESTS PASSED");
  } finally {
    chrome.proc.kill("SIGTERM");
    isolated.proc.kill("SIGTERM");
    nonIsolated.server.close();
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup race with exiting Chrome process.
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
