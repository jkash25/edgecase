import { NextResponse } from "next/server";
import { adminSupabase, isAdminRequest } from "@/lib/admin-server";

export async function POST(request: Request) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Sign in as admin first." }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Send a valid scheduling request." }, { status: 400 }); }
  if (typeof body !== "object" || body === null ||
    !("batchId" in body) || typeof body.batchId !== "string" ||
    !("candidateId" in body) || typeof body.candidateId !== "string" ||
    !("gameDate" in body) || typeof body.gameDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.gameDate) ||
    !("position" in body) || typeof body.position !== "number" || !Number.isInteger(body.position) || body.position < 1 || body.position > 7) {
    return NextResponse.json({ error: "Choose a candidate, future date, and position from 1 to 7." }, { status: 400 });
  }
  try {
    const result = await adminSupabase<unknown[]>("rpc/admin_schedule_content_candidate", {
      method: "POST", body: JSON.stringify({ p_batch_id: body.batchId, p_candidate_id: body.candidateId, p_game_date: body.gameDate, p_position: body.position }),
    });
    return NextResponse.json({ scheduled: true, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not schedule candidate.";
    console.error("Unable to schedule approved content", error);
    const conflict = /already scheduled|past|position|answers|not found|tier/i.test(message);
    return NextResponse.json({ error: message.replace(/^Supabase request failed \(\d+\):\s*/, "") }, { status: conflict ? 409 : 503 });
  }
}
