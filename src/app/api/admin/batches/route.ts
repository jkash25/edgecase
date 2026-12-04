import { NextResponse } from "next/server";
import { adminSupabase, isAdminRequest } from "@/lib/admin-server";

function validContent(content: unknown) {
  if (typeof content !== "object" || content === null) return false;
  const batch = content as { schemaVersion?: unknown; briefId?: unknown; model?: unknown; candidates?: unknown };
  return batch.schemaVersion === 1 && typeof batch.briefId === "string" && typeof batch.model === "string" &&
    Array.isArray(batch.candidates) && batch.candidates.length > 0 && batch.candidates.every((candidate) =>
      typeof candidate === "object" && candidate !== null && typeof candidate.id === "string" &&
      typeof candidate.text === "string" && Array.isArray(candidate.answers));
}

export async function GET(request: Request) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Sign in as admin first." }, { status: 401 });
  try {
    const batches = await adminSupabase<unknown[]>("content_batches?select=id,brief_id,model,status,content,created_at,updated_at&order=created_at.desc&limit=50");
    const schedule = await adminSupabase<unknown[]>("daily_sets?select=game_date,position,prompt_id,prompt:prompts(text,category)&game_date=gte." + new Date().toISOString().slice(0, 10) + "&order=game_date.asc,position.asc&limit=100");
    return NextResponse.json({ batches, schedule });
  } catch (error) {
    console.error("Unable to load admin content", error);
    return NextResponse.json({ error: "Could not load the editorial queue." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Sign in as admin first." }, { status: 401 });
  const size = Number(request.headers.get("content-length") ?? 0);
  if (size > 2_000_000) return NextResponse.json({ error: "Review batch is too large (2 MB maximum)." }, { status: 413 });
  let content: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > 2_000_000) return NextResponse.json({ error: "Review batch is too large (2 MB maximum)." }, { status: 413 });
    content = JSON.parse(raw);
  } catch { return NextResponse.json({ error: "Upload a valid JSON review batch." }, { status: 400 }); }
  if (!validContent(content)) return NextResponse.json({ error: "This file is not a supported generated content batch." }, { status: 400 });
  const value = content as { briefId: string; model: string };
  try {
    const rows = await adminSupabase<{ id: string }[]>("content_batches?select=id", {
      method: "POST", headers: { Prefer: "return=representation" },
      body: JSON.stringify({ brief_id: value.briefId, model: value.model, content, status: "review" }),
    });
    return NextResponse.json({ id: rows[0].id }, { status: 201 });
  } catch (error) {
    console.error("Unable to save review batch", error);
    return NextResponse.json({ error: "Could not add that batch to the review queue." }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  if (!isAdminRequest(request)) return NextResponse.json({ error: "Sign in as admin first." }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Send a valid batch update." }, { status: 400 }); }
  if (typeof body !== "object" || body === null || !("id" in body) || typeof body.id !== "string" || !("content" in body) || !validContent(body.content)) {
    return NextResponse.json({ error: "Batch ID and valid batch content are required." }, { status: 400 });
  }
  try {
    const rows = await adminSupabase<{ id: string }[]>("content_batches?id=eq." + encodeURIComponent(body.id) + "&status=eq.review&select=id", {
      method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ content: body.content, updated_at: new Date().toISOString() }),
    });
    if (rows.length !== 1) return NextResponse.json({ error: "This batch is no longer open for edits." }, { status: 409 });
    return NextResponse.json({ saved: true });
  } catch (error) {
    console.error("Unable to update review batch", error);
    return NextResponse.json({ error: "Could not save this review batch." }, { status: 503 });
  }
}
