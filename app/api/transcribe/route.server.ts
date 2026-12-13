import { NextRequest, NextResponse } from "next/server";
import path from "node:path";
import {
  DEFAULT_TRANSCRIPT_LANGUAGE,
  isTranscriptLanguage,
  type TranscriptLanguage,
} from "@/lib/languages";
import { isLocalRequest } from "@/lib/localRequest";
import { sanitizeTranscriptionConfig } from "@/lib/transcription/configStore";
import { createStageTracker } from "@/lib/transcription/diagnostics";
import {
  ensureCompatibleLocalRuntime,
  getLastTranscriptionFailure,
  getLocalTranscriptionDiagnostics,
  LocalRuntimeUnavailableError,
  logTranscriptionDiagnostic,
  recordTranscriptionFailure,
  repairManagedRuntime,
  transcribeWavLocally,
  updateLocalTranscriptionConfig,
} from "@/lib/transcription/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
/** Canonical repo-local runner used by the Python WhisperX / faster-whisper adapter. */
const RUNNER_SCRIPT_PATH = path.join(process.cwd(), "scripts", "whisperx_transcribe.py");

class InvalidLanguageError extends Error {}

function parseLanguageField(raw: FormDataEntryValue | null): TranscriptLanguage {
  if (raw === null || raw === "") return DEFAULT_TRANSCRIPT_LANGUAGE;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (isTranscriptLanguage(normalized)) return normalized;
  }
  throw new InvalidLanguageError(
    `Unsupported transcription language "${String(raw)}". Expected hinglish, hi, mr, en, ur, or auto.`
  );
}

/**
 * GET /api/transcribe — inspect local transcription runtime health, detected
 * engines, compute device, config file location, and OS-specific setup steps.
 */
export async function GET(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { error: "This local transcription endpoint only accepts requests from localhost." },
      { status: 403 }
    );
  }
  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  const diagnostics = getLocalTranscriptionDiagnostics({ refresh });
  return NextResponse.json(diagnostics, {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * PATCH /api/transcribe — persist user-configured local transcription runtime
 * settings (custom Python / whisper-cli path, preferred engine/model/device)
 * and return refreshed diagnostics.
 */
export async function PATCH(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { error: "This local transcription endpoint only accepts requests from localhost." },
      { status: 403 }
    );
  }
  try {
    const body = (await request.json()) as Record<string, unknown>;
    if (body?.action === "repair") {
      const targetPath =
        typeof body.targetPythonPath === "string" && body.targetPythonPath.trim()
          ? body.targetPythonPath.trim()
          : undefined;
      const diagnostics = await repairManagedRuntime(targetPath);
      return NextResponse.json(diagnostics, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const patch: Record<string, unknown> = {};
    const sanitized = sanitizeTranscriptionConfig(body);
    // Preserve explicit empty-string clears for optional fields.
    for (const key of [
      "customPythonPath",
      "customBinaryPath",
      "customWhisperCppModelPath",
      "preferredEngine",
      "preferredModel",
      "preferredDevice",
    ] as const) {
      if (key in body) {
        patch[key] =
          body[key] === "" || body[key] === null ? undefined : sanitized[key];
      }
    }
    const diagnostics = updateLocalTranscriptionConfig(patch);
    return NextResponse.json(diagnostics, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid configuration payload." },
      { status: 400 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { error: "This local transcription endpoint only accepts requests from localhost." },
      { status: 403 }
    );
  }

  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Upload a WAV file in the 'file' field." },
        { status: 400 }
      );
    }

    let language: TranscriptLanguage;
    try {
      language = parseLanguageField(form.get("language"));
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Invalid transcription language." },
        { status: 400 }
      );
    }

    if (file.size < 44 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "WAV file is empty or exceeds the 200 MB upload limit." },
        { status: 413 }
      );
    }
    if (!file.name.toLowerCase().endsWith(".wav")) {
      return NextResponse.json(
        { error: "Only WAV audio is accepted." },
        { status: 415 }
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    if (
      bytes.toString("ascii", 0, 4) !== "RIFF" ||
      bytes.toString("ascii", 8, 12) !== "WAVE"
    ) {
      return NextResponse.json(
        { error: "The uploaded audio is not a valid WAV container." },
        { status: 400 }
      );
    }

    // Check runtime availability & PyAV compatibility up front (auto-repairing
    // managed environments with incompatible PyAV before streaming).
    const preflight = await ensureCompatibleLocalRuntime();
    if (!preflight.ready) {
      const failureReport = recordTranscriptionFailure({
        err: preflight.errorMessage ?? "Local transcription runtime unavailable",
        failedStage: "audio_preparation",
        lastSuccessfulStage: null,
        httpStatus: 503,
        diagnostics: preflight,
      });
      logTranscriptionDiagnostic(
        "api:transcribe:preflight",
        preflight.errorMessage ?? "Local transcription runtime unavailable"
      );
      return NextResponse.json(
        {
          error: "Transcription couldn't be completed.",
          code: preflight.errorCode ?? "NO_LOCAL_RUNTIME",
          diagnostics: preflight,
          failureReport,
          runnerScript: RUNNER_SCRIPT_PATH,
        },
        { status: 503 }
      );
    }

    const wantsStream =
      request.headers.get("accept")?.includes("application/x-ndjson") ?? false;

    if (wantsStream) {
      const encoder = new TextEncoder();
      const responseTracker = createStageTracker((entry) => {
        logTranscriptionDiagnostic(`stage:${entry.stage}`, JSON.stringify(entry));
      });
      responseTracker.start("backend_response_completion");
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const sendLine = (obj: Record<string, unknown>) => {
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
            } catch {
              // stream already closed
            }
          };
          // Keep HTTP/1.1 chunked connections alive across long CPU segments so
          // browsers with 60s idle read timeouts (e.g. Safari/WebKit) never drop
          // an active transcription mid-run.
          const heartbeatTimer = setInterval(() => {
            sendLine({ type: "heartbeat", ts: Date.now() });
          }, 5000);
          try {
            const result = await transcribeWavLocally({
              wavBytes: bytes,
              language,
              emitProgress: true,
              signal: request.signal,
              onProgress: (ev) => {
                sendLine({
                  type: "progress",
                  message: ev.message,
                  value: ev.value ?? null,
                  partial: ev.partial,
                  previewWords: ev.previewWords,
                  previewReset: ev.previewReset,
                });
              },
            });
            sendLine({ type: "complete", ...result });
            responseTracker.end("backend_response_completion", "ok", {
              detail: `words=${result.words.length}`,
            });
          } catch (err) {
            const code =
              err instanceof LocalRuntimeUnavailableError ? err.code : "TRANSCRIPTION_FAILED";
            const failureReport =
              getLastTranscriptionFailure() ??
              recordTranscriptionFailure({
                err,
                failedStage: "backend_response_completion",
                httpStatus: 500,
              });
            responseTracker.end("backend_response_completion", "error", { error: err });
            logTranscriptionDiagnostic("api:transcribe:stream", err);
            sendLine({
              type: "error",
              message: "Transcription couldn't be completed.",
              code,
              failureReport,
            });
          } finally {
            clearInterval(heartbeatTimer);
            try {
              controller.close();
            } catch {
              // already closed
            }
          }
        },
      });

      return new NextResponse(stream, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
        },
      });
    }

    const result = await transcribeWavLocally({
      wavBytes: bytes,
      language,
      emitProgress: false,
      signal: request.signal,
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof LocalRuntimeUnavailableError) {
      const failureReport = recordTranscriptionFailure({
        err: error,
        failedStage: "audio_preparation",
        httpStatus: 503,
        diagnostics: error.diagnostics,
      });
      logTranscriptionDiagnostic("api:transcribe:unavailable", error);
      return NextResponse.json(
        {
          error: "Transcription couldn't be completed.",
          code: error.code,
          diagnostics: error.diagnostics,
          failureReport,
        },
        { status: 503 }
      );
    }
    const failureReport =
      getLastTranscriptionFailure() ??
      recordTranscriptionFailure({
        err: error,
        failedStage: "backend_response_completion",
        httpStatus: 500,
      });
    logTranscriptionDiagnostic("api:transcribe:post", error);
    return NextResponse.json(
      {
        error: "Transcription couldn't be completed.",
        code: "TRANSCRIPTION_FAILED",
        failureReport,
      },
      { status: 500 }
    );
  }
}
