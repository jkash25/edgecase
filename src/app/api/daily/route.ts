import { NextResponse } from "next/server";
import { demoPrompts, tierPoints } from "@/lib/demo-content";
import {
  currentGameDate,
  hasSupabaseConfig,
  loadDailyPrompts,
  loadPlayerProgress,
  loadPublicTiers,
  type PublicTier,
} from "@/lib/supabase-rest";

export const dynamic = "force-dynamic";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  try {
    const anonId = new URL(request.url).searchParams.get("anonId");
    if (anonId && !uuidPattern.test(anonId)) {
      return NextResponse.json({ error: "A valid anonymous player ID is required." }, { status: 400 });
    }
    const configured = hasSupabaseConfig();
    const prompts = configured
      ? await loadDailyPrompts()
      : demoPrompts.map(({ id, text, category }) => ({ id, text, category }));
    const tiers: PublicTier[] = configured
      ? await loadPublicTiers()
      : Object.entries(tierPoints).map(([tier, points]) => ({ tier, points }));
    const progress = configured && anonId
      ? await loadPlayerProgress(currentGameDate(), anonId, prompts.map((prompt) => prompt.id))
      : [];

    return NextResponse.json({ prompts, tiers, progress });
  } catch (error) {
    console.error("Unable to load daily prompts", error);
    return NextResponse.json(
      { error: "Today's daily dive could not be loaded. Please try again shortly." },
      { status: 503 },
    );
  }
}
