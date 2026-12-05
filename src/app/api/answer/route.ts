import { NextResponse } from "next/server";
import { demoPrompts, tierPoints } from "@/lib/demo-content";
import { matchAnswer, matchDemoAnswer } from "@/lib/matching";
import {
  currentGameDate,
  hasSupabaseConfig,
  isPromptInDailySet,
  loadStoredPrompt,
  saveSubmission,
} from "@/lib/supabase-rest";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Send a valid JSON answer." }, { status: 400 });
  }

  if (
    typeof body !== "object" ||
    body === null ||
    !("promptId" in body) ||
    !("input" in body) ||
    typeof body.promptId !== "string" ||
    typeof body.input !== "string"
  ) {
    return NextResponse.json({ error: "A prompt and answer are required." }, { status: 400 });
  }

  const answerBody = body as { promptId: string; input: string; anonId?: unknown };
  const promptId = answerBody.promptId.trim();
  const input = answerBody.input.trim();
  if (!promptId || promptId.length > 100 || !input || input.length > 120) {
    return NextResponse.json({ error: "Answers must be between 1 and 120 characters." }, { status: 400 });
  }

  let configured: boolean;
  try {
    configured = hasSupabaseConfig();
  } catch (error) {
    console.error("Supabase configuration is incomplete", error);
    return NextResponse.json({ error: "The game service is not configured correctly." }, { status: 503 });
  }

  if (!configured) {
    const prompt = demoPrompts.find((item) => item.id === promptId);
    if (!prompt) {
      return NextResponse.json({ error: "That prompt is no longer available." }, { status: 404 });
    }
    const match = matchDemoAnswer(prompt, input);
    if (!match) {
      return NextResponse.json({
        matched: false,
        canonical: null,
        tier: null,
        points: 0,
        note: "We do not recognize that answer yet. Try another while time remains.",
      });
    }
    return NextResponse.json({
      matched: true,
      canonical: match.canonical,
      tier: match.tier,
      points: tierPoints[match.tier],
      note: match.note,
    });
  }

  if (typeof answerBody.anonId !== "string" || !uuidPattern.test(answerBody.anonId)) {
    return NextResponse.json({ error: "A valid anonymous player ID is required." }, { status: 400 });
  }

  try {
    const date = currentGameDate();
    if (!(await isPromptInDailySet(promptId, date))) {
      return NextResponse.json({ error: "That prompt is not part of today's daily dive." }, { status: 404 });
    }
    const prompt = await loadStoredPrompt(promptId);
    if (!prompt) {
      return NextResponse.json({ error: "That prompt is no longer available." }, { status: 404 });
    }

    const match = matchAnswer(
      prompt.answers.map((answer) => ({
        ...answer,
        aliases: answer.aliases.map((alias) => alias.alias_norm),
      })),
      input,
    );
    const outcome = await saveSubmission({
      date,
      promptId,
      anonId: answerBody.anonId,
      rawInput: input,
      answerId: match?.id ?? null,
    });

    if (outcome.already_answered) {
      return NextResponse.json(outcome);
    }
    return NextResponse.json(outcome);
  } catch (error) {
    console.error("Unable to record answer", error);
    return NextResponse.json({ error: "The game service is temporarily unavailable." }, { status: 503 });
  }
}
