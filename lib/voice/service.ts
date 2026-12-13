/**
 * Regenerate Speech (Beta): the local voice engine, server side.
 *
 * Runs `scripts/voice_regenerate.py --serve` in its own managed Python venv
 * (set up with `npm run setup:voice` or the in-app Install button, separate from the transcription venv so
 * PyTorch never disturbs faster-whisper). One long-lived worker keeps the
 * model loaded between lines; it exits after IDLE_MS without work. Requests
 * run one at a time.
 *
 * Shared by the dev server route (app/api/voice/route.server.ts) and the
 * Electron main process (electron/voice.ts). Node-only.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createHostPlatformEnv,
  getHotScriptCacheDir,
  getHotScriptDataDir,
  getTranscriptionScriptsDir,
  venvPythonCandidates,
  type PlatformEnv,
} from "../transcription/paths";

export const VOICE_SCRIPT = "voice_regenerate.py";
export const VOICE_SETUP_COMMAND = "npm run setup:voice";
export const VOICE_SETUP_SCRIPT = "setup-voice.mjs";
/** PyTorch + Chatterbox (~1 GB) and the model weights (~3 GB) on a slow line. */
const INSTALL_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** Languages the engine speaks (mirrors lib/regenerate.ts VOICE_LANGUAGE_FOR values). */
const ENGINE_LANGUAGES = new Set(["hi", "en", "es", "fr", "de", "pt", "zh", "sv"]);
export const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_TEXT_CHARS = 300;
/** Unload the model after this long without a request. */
const IDLE_MS = 10 * 60 * 1000;
/** First request includes the model load (and, once, its download). */
const REQUEST_TIMEOUT_MS = 15 * 60 * 1000;

import type { VoiceStatusInfo } from "./types";

export type VoiceStatus = VoiceStatusInfo;

export interface VoiceResult {
  wav: Uint8Array;
  /** Seconds of speech in `wav` (silence trimmed). */
  duration: number;
  sampleRate: number;
  device: string;
  engine: string;
}

export class VoiceEngineError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "VoiceEngineError";
  }
}

export function getManagedVoiceVenvDir(pEnv: PlatformEnv = createHostPlatformEnv()): string {
  return path.join(getHotScriptDataDir(pEnv), "voice", ".venv");
}

function resolvePython(pEnv: PlatformEnv): string | null {
  const override = pEnv.env.HOTSCRIPT_VOICE_PYTHON?.trim();
  if (override) return existsSync(override) ? override : null;
  for (const candidate of venvPythonCandidates(getManagedVoiceVenvDir(pEnv), pEnv.platform)) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Env for the runner: chatterbox's Chinese segmenter caches under the app, not in ~/.pkuseg. */
function runnerEnv(pEnv: PlatformEnv): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONUNBUFFERED: "1",
    PYTHONIOENCODING: "utf-8",
    PKUSEG_HOME: path.join(getHotScriptCacheDir(pEnv), "voice", "pkuseg"),
  };
}

function scriptPath(pEnv: PlatformEnv): string {
  return path.join(getTranscriptionScriptsDir(pEnv), VOICE_SCRIPT);
}

function setupScriptPath(pEnv: PlatformEnv): string {
  return path.join(getTranscriptionScriptsDir(pEnv), VOICE_SETUP_SCRIPT);
}

let statusCache: { at: number; value: VoiceStatus } | null = null;

/** One install at a time: two pip runs into the same venv would corrupt it. */
const install: { running: boolean; error: string | null } = { running: false, error: null };

/** setup-voice.mjs ends a failed run with "[setup:voice] ERROR: <reason>". */
function setupFailureReason(output: string): string {
  const marked = output
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.includes("[setup:voice] ERROR:"))
    .pop();
  if (marked) return marked.replace(/^.*\[setup:voice\] ERROR:\s*/, "");
  const last = output.trim().split("\n").pop()?.trim();
  return last || "Voice engine setup failed.";
}

/**
 * Install (or finish installing) the voice engine in the background by running
 * the bundled setup-voice.mjs, the same script `npm run setup:voice` runs.
 * Returns at once; callers poll getVoiceStatus() until `installing` clears.
 *
 * Inside Electron, process.execPath is the HotScript app itself, so it is told
 * to behave as plain Node (as repairManagedRuntime does); otherwise this would
 * open a second window.
 */
export function startVoiceInstall(): VoiceStatus {
  const pEnv = createHostPlatformEnv();
  const current = getVoiceStatus();
  if (install.running || current.ready || !current.canInstall) return current;

  install.running = true;
  install.error = null;
  statusCache = null;
  let output = "";
  const keep = (chunk: Buffer | string) => {
    output = (output + chunk.toString()).slice(-16_000);
  };
  const finish = (error: string | null) => {
    if (!install.running) return;
    clearTimeout(timer);
    install.running = false;
    install.error = error;
    statusCache = null;
    if (error) console.error("[HotScript:voice] setup failed:", output.slice(-4000));
  };

  const scriptsDir = getTranscriptionScriptsDir(pEnv);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(process.execPath, [setupScriptPath(pEnv)], {
      cwd: scriptsDir,
      env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env,
      windowsHide: true,
      shell: false,
    });
  } catch (err) {
    install.running = false;
    install.error = err instanceof Error ? err.message : String(err);
    return getVoiceStatus({ refresh: true });
  }
  const timer = setTimeout(() => {
    child.kill();
    finish("Voice engine setup took too long and was stopped. Try again.");
  }, INSTALL_TIMEOUT_MS);
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  child.on("error", (err) => finish(err.message));
  child.on("close", (code) => finish(code === 0 ? null : setupFailureReason(output)));
  return getVoiceStatus();
}

/** Is the voice engine installed? Cached for a minute (the check imports torch). */
export function getVoiceStatus({ refresh = false } = {}): VoiceStatus {
  const pEnv = createHostPlatformEnv();
  const canInstall = existsSync(setupScriptPath(pEnv)) && !pEnv.env.HOTSCRIPT_VOICE_PYTHON?.trim();
  if (install.running) {
    // The venv is half-built while setup runs: don't try to start it.
    return {
      engine: "chatterbox-multilingual",
      python: null,
      setupCommand: VOICE_SETUP_COMMAND,
      ready: false,
      canInstall,
      installing: true,
    };
  }
  if (!refresh && statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  const python = resolvePython(pEnv);
  const base = {
    engine: "chatterbox-multilingual",
    python,
    setupCommand: VOICE_SETUP_COMMAND,
    canInstall,
    ...(install.error ? { installError: install.error } : {}),
  };
  let value: VoiceStatus;
  if (!python) {
    value = { ...base, ready: false, reason: "The voice engine isn't installed yet." };
  } else if (!existsSync(scriptPath(pEnv))) {
    value = { ...base, ready: false, reason: `${VOICE_SCRIPT} is missing from the app.` };
  } else {
    const res = spawnSync(python, [scriptPath(pEnv), "--check"], {
      encoding: "utf8",
      timeout: 60_000,
      env: runnerEnv(pEnv),
    });
    const line = (res.stdout ?? "").trim().split("\n").pop() ?? "";
    let parsed: { ok?: boolean; device?: string; error?: string } = {};
    try {
      parsed = JSON.parse(line);
    } catch {
      // fall through: not ready
    }
    value = parsed.ok
      ? { ...base, ready: true, device: parsed.device }
      : {
          ...base,
          ready: false,
          reason: "The voice engine is installed but can't start. Run setup again.",
        };
  }
  statusCache = { at: Date.now(), value };
  return value;
}

// ── Worker ───────────────────────────────────────────────────────────────────

interface Pending {
  resolve: (reply: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let worker: ChildProcessWithoutNullStreams | null = null;
const pending = new Map<string, Pending>();
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let stderrTail = "";

function failAll(err: Error) {
  for (const [id, p] of pending) {
    clearTimeout(p.timer);
    p.reject(err);
    pending.delete(id);
  }
}

function stopWorker() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const w = worker;
  worker = null;
  if (w && w.exitCode === null) w.kill();
}

function startWorker(python: string, script: string): ChildProcessWithoutNullStreams {
  const child = spawn(python, [script, "--serve"], {
    env: runnerEnv(createHostPlatformEnv()),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      let reply: Record<string, unknown>;
      try {
        reply = JSON.parse(line);
      } catch {
        continue;
      }
      const id = typeof reply.id === "string" ? reply.id : null;
      const p = id ? pending.get(id) : undefined;
      if (!p || !id) continue;
      clearTimeout(p.timer);
      pending.delete(id);
      p.resolve(reply);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-4000);
  });
  const onGone = () => {
    if (worker === child) worker = null;
    failAll(
      new VoiceEngineError("crashed", `The voice engine stopped.\n${stderrTail.slice(-1500)}`)
    );
  };
  child.on("exit", onGone);
  child.on("error", onGone);
  return child;
}

function request(
  python: string,
  script: string,
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!worker || worker.exitCode !== null) worker = startWorker(python, script);
  const w = worker;
  if (idleTimer) clearTimeout(idleTimer);
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      stopWorker();
      reject(new VoiceEngineError("timeout", "The voice engine took too long and was stopped."));
    }, REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.stdin.write(JSON.stringify({ id, ...body }) + "\n");
  }).finally(() => {
    if (pending.size === 0) {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(stopWorker, IDLE_MS);
      idleTimer.unref?.();
    }
  }) as Promise<Record<string, unknown>>;
}

function voiceTempDir(): string {
  const dir = path.join(os.tmpdir(), "hotscript-voice");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function isWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  const tag = (o: number) =>
    String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  return tag(0) === "RIFF" && tag(8) === "WAVE";
}

/**
 * Speak `text` in the voice of `referenceWav`. Validates everything (this is a
 * trust boundary: the route and IPC handler pass renderer input straight in).
 */
export async function generateVoiceLine({
  text,
  language,
  referenceWav,
  signal,
}: {
  text: string;
  language: string;
  referenceWav: Uint8Array;
  signal?: AbortSignal;
}): Promise<VoiceResult> {
  const clean = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  if (!clean || [...clean].length > MAX_VOICE_TEXT_CHARS) {
    throw new VoiceEngineError("bad-text", "Type the new line (up to 300 characters).");
  }
  if (!ENGINE_LANGUAGES.has(language)) {
    throw new VoiceEngineError("language", "Regenerate isn't available for this language yet.");
  }
  if (
    !(referenceWav instanceof Uint8Array) ||
    referenceWav.byteLength > MAX_REFERENCE_BYTES ||
    !isWav(referenceWav)
  ) {
    throw new VoiceEngineError("bad-reference", "The voice reference audio is invalid.");
  }
  if (install.running) {
    throw new VoiceEngineError(
      "installing",
      "The voice engine is still installing. Try again when it finishes."
    );
  }
  const pEnv = createHostPlatformEnv();
  const python = resolvePython(pEnv);
  if (!python) {
    throw new VoiceEngineError(
      "not-installed",
      `The voice engine isn't installed. Run: ${VOICE_SETUP_COMMAND}`
    );
  }
  const script = scriptPath(pEnv);

  // One file per distinct reference, so the worker's cached voice is reused.
  const dir = voiceTempDir();
  const refPath = path.join(
    dir,
    `ref-${createHash("sha256").update(referenceWav).digest("hex").slice(0, 24)}.wav`
  );
  if (!existsSync(refPath)) await writeFile(refPath, referenceWav, { mode: 0o600 });
  const outPath = path.join(dir, `out-${randomUUID()}.wav`);

  const run = queue.then(async () => {
    if (signal?.aborted) throw new VoiceEngineError("aborted", "Cancelled.");
    const reply = await request(python, script, {
      text: clean,
      language,
      ref: refPath,
      out: outPath,
    });
    if (!reply.ok) {
      throw new VoiceEngineError(
        typeof reply.code === "string" ? reply.code : "failed",
        typeof reply.error === "string" ? reply.error : "The voice engine failed."
      );
    }
    try {
      const wav = new Uint8Array(await readFile(outPath));
      return {
        wav,
        duration: Number(reply.duration) || 0,
        sampleRate: Number(reply.sample_rate) || 24000,
        device: String(reply.device ?? "cpu"),
        engine: String(reply.engine ?? "chatterbox-multilingual"),
      } satisfies VoiceResult;
    } finally {
      await rm(outPath, { force: true });
    }
  });
  // Keep the queue alive past failures.
  queue = run.catch(() => {});
  return run;
}

/** Stop the worker (app quit). */
export function shutdownVoiceEngine(): void {
  failAll(new VoiceEngineError("aborted", "The voice engine was shut down."));
  stopWorker();
}
