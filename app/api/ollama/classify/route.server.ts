import { NextRequest, NextResponse } from "next/server";
import { PREFERRED_OLLAMA_MODELS } from "@/lib/localAiFillers";
import { isLocalRequest } from "@/lib/localRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OLLAMA_BASE = "http://127.0.0.1:11434";

export async function POST(request: NextRequest) {
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { available: false, proposals: [], error: "Local requests only." },
      { status: 403 }
    );
  }

  let body: {
    language?: string;
    preferredModel?: string;
    words?: Array<{ id: number; text: string; start: number; end: number }>;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { available: false, proposals: [], error: "Invalid JSON payload." },
      { status: 400 }
    );
  }

  const words = Array.isArray(body.words) ? body.words.slice(0, 350) : [];
  if (words.length === 0) {
    return NextResponse.json({ available: true, proposals: [] });
  }

  let availableModels: string[] = [];
  try {
    const tagsRes = await fetch(`${OLLAMA_BASE}/api/tags`, {
      signal: AbortSignal.timeout(2500),
    });
    if (!tagsRes.ok) {
      return NextResponse.json({
        available: false,
        proposals: [],
        error: "Ollama daemon did not respond.",
      });
    }
    const tagsJson = (await tagsRes.json()) as {
      models?: Array<{ name?: string }>;
    };
    availableModels = (tagsJson.models ?? [])
      .map((m) => m.name)
      .filter((n): n is string => typeof n === "string" && n.length > 0);
  } catch {
    return NextResponse.json({
      available: false,
      proposals: [],
      error: "Local Ollama is not running on 127.0.0.1:11434.",
    });
  }

  const chosenModel =
    (body.preferredModel && availableModels.includes(body.preferredModel)
      ? body.preferredModel
      : undefined) ??
    PREFERRED_OLLAMA_MODELS.find((m) => availableModels.includes(m)) ??
    availableModels[0];

  if (!chosenModel) {
    return NextResponse.json({
      available: false,
      availableModels: [],
      proposals: [],
      error: "No local Ollama models installed.",
    });
  }

  const compactWords = words.map((w) => `${w.id}:${w.text}`).join(" ");
  const prompt = [
    "You analyze a speech transcript for conversational disfluencies (pet phrases, false starts, stutters, or context-dependent fillers like मतलब, यार, अच्छा, तो, basically, actually, you know).",
    "NEVER suggest meaningful content words or valid pronouns like हम, मैंने, मेरा, वीडियो.",
    "Return ONLY valid JSON matching: {\"proposals\":[{\"wordIds\":[12],\"reason\":\"short explanation\"}]} using existing numeric word IDs from the input.",
    `Language mode: ${body.language || "hinglish"}.`,
    `Transcript (id:word): ${compactWords}`,
  ].join("\n");

  try {
    const genRes = await fetch(`${OLLAMA_BASE}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        model: chosenModel,
        prompt,
        format: "json",
        stream: false,
        options: { temperature: 0.1, num_predict: 512 },
      }),
    });
    if (!genRes.ok) {
      return NextResponse.json({
        available: false,
        model: chosenModel,
        availableModels,
        proposals: [],
        error: `Ollama returned ${genRes.status}.`,
      });
    }
    const genJson = (await genRes.json()) as { response?: string };
    let parsed: { proposals?: unknown } = {};
    try {
      parsed = JSON.parse(genJson.response || "{}");
    } catch {
      parsed = {};
    }
    return NextResponse.json({
      available: true,
      model: chosenModel,
      availableModels,
      proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
    });
  } catch {
    return NextResponse.json({
      available: false,
      model: chosenModel,
      availableModels,
      proposals: [],
      error: "Local Ollama request timed out.",
    });
  }
}
