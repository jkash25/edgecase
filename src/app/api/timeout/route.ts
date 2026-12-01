import { NextResponse } from "next/server";
import {
  currentGameDate,
  hasSupabaseConfig,
  isPromptInDailySet,
  saveSubmission,
} from "@/lib/supabase-rest";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Send a valid timeout request." }, { status: 400 });
  }
  if (
    typeof body !== "object" || body === null ||
    !("promptId" in body) || typeof body.promptId !== "string" ||
    !("anonId" in body) || typeof body.anonId !== "string" || !uuidPattern.test(body.anonId)
  ) {
    return NextResponse.json({ error: "A prompt and valid anonymous player ID are required." }, { status: 400 });
  }

  try {
    if (!hasSupabaseConfig()) return NextResponse.json({ stored: false });
    const date = currentGameDate();
    if (!(await isPromptInDailySet(body.promptId, date))) {
      return NextResponse.json({ error: "That prompt is not part of today's daily dive." }, { status: 404 });
    }
    const outcome = await saveSubmission({
      date,
      promptId: body.promptId,
      anonId: body.anonId,
      rawInput: "",
      answerId: null,
      timedOut: true,
    });
    if (outcome.already_answered) {
      return NextResponse.json({ stored: true, alreadyCompleted: true });
    }
    return NextResponse.json({ stored: true });
  } catch (error) {
    console.error("Unable to record timeout", error);
    return NextResponse.json({ error: "The game service is temporarily unavailable." }, { status: 503 });
  }
}
