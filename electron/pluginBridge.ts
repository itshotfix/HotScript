/**
 * Loopback HTTP bridge (127.0.0.1:48910) for HotScript-Plugin (Adobe Premiere Pro
 * and After Effects UXP panel). Runs strictly on loopback; never binds 0.0.0.0.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { app } from "electron";
import { detectFillerCandidates } from "../lib/fillers";
import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
  type TranscriptLanguage,
} from "../lib/languages";
import { findSilenceRanges } from "../lib/silences";
import { transcribeWavLocally } from "../lib/transcription/service";
import { resolveBinary } from "./ffmpegRunner";

const execFileAsync = promisify(execFile);

export const PLUGIN_BRIDGE_HOST = "127.0.0.1";
export const PLUGIN_BRIDGE_PORT = 48910;

let server: Server | null = null;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1024 * 1024) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
}

function getFfmpegExecutable(): string {
  const repoRoot = join(__dirname, "..");
  const resolved = resolveBinary({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot,
  });
  if (resolved && existsSync(resolved)) return resolved;
  return "ffmpeg";
}

async function extractWav16kMono(mediaPath: string): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), "hotscript-plugin-"));
  const wavPath = join(dir, "audio.wav");
  try {
    await execFileAsync(getFfmpegExecutable(), [
      "-y",
      "-i",
      mediaPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      wavPath,
    ]);
    const buf = await readFile(wavPath);
    return new Uint8Array(buf);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleTranscribe(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req);
  const mediaPath = typeof body.mediaPath === "string" ? body.mediaPath.trim() : "";
  if (!mediaPath || !existsSync(mediaPath)) {
    sendJson(res, 400, { error: "Media file not found on disk." });
    return;
  }

  const language: TranscriptLanguage =
    typeof body.language === "string" && isTranscriptLanguage(body.language)
      ? body.language
      : DEFAULT_TRANSCRIPT_LANGUAGE;

  const wavBytes = await extractWav16kMono(mediaPath);
  const result = await transcribeWavLocally({
    wavBytes,
    language,
    emitProgress: false,
  });

  const fillerResult = detectFillerCandidates({
    words: result.words,
    transcriptLanguage: language,
    customEntries: [],
  });

  const fillerByWordId = new Map<number, "confirmed" | "possible">();
  for (const cand of fillerResult.confirmedActive) {
    for (const id of cand.wordIds) fillerByWordId.set(id, "confirmed");
  }
  for (const cand of fillerResult.possibleActive) {
    for (const id of cand.wordIds) {
      if (!fillerByWordId.has(id)) fillerByWordId.set(id, "possible");
    }
  }

  const words = result.words.map((w) => ({
    id: w.id,
    text: w.text,
    ...(w.altText ? { altText: w.altText } : {}),
    start: w.start,
    end: w.end,
    speaker: w.speaker,
    deleted: w.deleted,
    ...(fillerByWordId.has(w.id) ? { fillerCategory: fillerByWordId.get(w.id) } : {}),
  }));

  const duration = words.length > 0 ? words[words.length - 1].end : 0;
  const silences = findSilenceRanges(result.words, duration, [], 0.8);

  sendJson(res, 200, { words, silences, language });
}

export function startPluginBridgeServer(): void {
  if (server) return;
  server = createServer((req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, {
        ok: true,
        host: "hotscript-desktop",
        version: app.getVersion(),
      });
      return;
    }
    if (req.method === "POST" && req.url === "/v1/transcribe") {
      void handleTranscribe(req, res).catch((err) => {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : "Transcription failed.",
        });
      });
      return;
    }
    sendJson(res, 404, { error: "Not found" });
  });

  server.on("error", () => {
    // Port already in use (e.g. another HotScript instance); ignore non-fatally.
  });
  server.listen(PLUGIN_BRIDGE_PORT, PLUGIN_BRIDGE_HOST);
}

export function stopPluginBridgeServer(): void {
  if (!server) return;
  server.close();
  server = null;
}
