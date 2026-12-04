import { createHmac, timingSafeEqual } from "node:crypto";

const cookieName = "edgecase_admin";
const sessionSeconds = 60 * 60 * 12;

function secret() {
  return process.env.ADMIN_SESSION_SECRET;
}

function signature(expiresAt: string) {
  if (!secret()) throw new Error("ADMIN_SESSION_SECRET is not configured.");
  return createHmac("sha256", secret()!).update(expiresAt).digest("hex");
}

export function createAdminSession() {
  const expiresAt = String(Math.floor(Date.now() / 1000) + sessionSeconds);
  return { name: cookieName, value: `${expiresAt}.${signature(expiresAt)}`, maxAge: sessionSeconds };
}

export function clearAdminSession() {
  return { name: cookieName, value: "", maxAge: 0 };
}

export function isAdminRequest(request: Request) {
  if (!secret()) return false;
  const cookie = request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  if (!cookie) return false;
  const [expiresAt, supplied] = cookie.split(".");
  if (!expiresAt || !supplied || !/^\d+$/.test(expiresAt) || Number(expiresAt) <= Math.floor(Date.now() / 1000)) return false;
  const expected = signature(expiresAt);
  const suppliedBuffer = Buffer.from(supplied, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer);
}

export function checkAdminPassword(password: unknown) {
  const expected = process.env.ADMIN_PASSWORD;
  if (typeof password !== "string" || !expected) return false;
  const providedBuffer = Buffer.from(password);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}

export function hasAdminConfig() {
  return Boolean(process.env.ADMIN_PASSWORD && process.env.ADMIN_SESSION_SECRET);
}

export async function adminSupabase<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server credentials are not configured.");
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) {
    const detail = await response.text();
    let message = detail;
    try {
      const parsed = JSON.parse(detail) as { message?: string; details?: string };
      message = [parsed.message, parsed.details].filter(Boolean).join(" — ") || detail;
    } catch { /* retain the raw service message */ }
    throw new Error(`Supabase request failed (${response.status}): ${message}`);
  }
  return response.status === 204 ? undefined as T : await response.json() as T;
}
