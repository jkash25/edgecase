import { NextResponse } from "next/server";
import { checkAdminPassword, clearAdminSession, createAdminSession, hasAdminConfig, isAdminRequest } from "@/lib/admin-server";

export async function GET(request: Request) {
  return NextResponse.json({ configured: hasAdminConfig(), authenticated: isAdminRequest(request) });
}

export async function POST(request: Request) {
  if (!hasAdminConfig()) return NextResponse.json({ error: "Admin login is not configured." }, { status: 503 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Send a valid login request." }, { status: 400 }); }
  const password = typeof body === "object" && body !== null && "password" in body ? body.password : null;
  if (!checkAdminPassword(password)) return NextResponse.json({ error: "That password was not accepted." }, { status: 401 });
  const session = createAdminSession();
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(session.name, session.value, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/",
    maxAge: session.maxAge,
  });
  return response;
}

export async function DELETE() {
  const session = clearAdminSession();
  const response = NextResponse.json({ authenticated: false });
  response.cookies.set(session.name, session.value, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: 0,
  });
  return response;
}
