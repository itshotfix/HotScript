import { NextRequest, NextResponse } from "next/server";
import { isLocalRequest } from "@/lib/localRequest";
import { startVoiceInstall } from "@/lib/voice/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/voice/install — start installing the local voice engine
 * (Regenerate Speech) in the background. Replies with the status at once;
 * poll GET /api/voice until `installing` clears.
 */
export async function POST(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { error: "This local voice endpoint only accepts requests from localhost." },
      { status: 403 }
    );
  }
  return NextResponse.json(startVoiceInstall(), { headers: { "Cache-Control": "no-store" } });
}
