import { NextRequest, NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/localRequest";
import {
  generateVoiceLine,
  getVoiceStatus,
  MAX_REFERENCE_BYTES,
  VoiceEngineError,
} from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LOCAL_ONLY = "This local voice endpoint only accepts requests from localhost.";

/** GET /api/voice — is the local voice engine (Regenerate Speech) installed? */
export async function GET(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json({ error: LOCAL_ONLY }, { status: 403 });
  }
  const refresh = request.nextUrl.searchParams.get("refresh") === "1";
  return NextResponse.json(getVoiceStatus({ refresh }), {
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/voice — multipart: `reference` (WAV of the speaker's voice),
 * `text`, `language`. Replies with the generated line as audio/wav; its
 * speech length is in the X-Voice-Duration header.
 */
export async function POST(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json({ error: LOCAL_ONLY }, { status: 403 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const reference = form.get("reference");
  const text = form.get("text");
  const language = form.get("language");
  if (!(reference instanceof File) || reference.size > MAX_REFERENCE_BYTES) {
    return NextResponse.json(
      { error: "Attach the voice reference as a WAV file." },
      { status: 400 }
    );
  }
  if (typeof text !== "string" || typeof language !== "string") {
    return NextResponse.json({ error: "Missing text or language." }, { status: 400 });
  }
  try {
    const result = await generateVoiceLine({
      text,
      language,
      referenceWav: new Uint8Array(await reference.arrayBuffer()),
      signal: request.signal,
    });
    return new NextResponse(Buffer.from(result.wav), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-Voice-Duration": String(result.duration),
        "X-Voice-Engine": result.engine,
        "X-Voice-Device": result.device,
      },
    });
  } catch (err) {
    const code = err instanceof VoiceEngineError ? err.code : "failed";
    const status =
      code === "not-installed"
        ? 503
        : code === "bad-text" || code === "language" || code === "bad-reference"
          ? 400
          : 500;
    console.error("[HotScript:voice]", err);
    return NextResponse.json(
      {
        error:
          err instanceof VoiceEngineError && status !== 500
            ? err.message
            : "The voice engine couldn't generate this line.",
        code,
      },
      { status }
    );
  }
}
