import { hmac, safeEqual } from "./crypto";

/**
 * Stateless signed session cookie for the single dashboard owner.
 * value = base64url(json payload) + "." + HMAC-SHA256(payload, key derived from APP_SECRET)
 * Edge/Node agnostic helpers (no next/headers import here, so proxy.ts can use them).
 */

export const SESSION_COOKIE = "rp_session";
export const SESSION_DAYS = 30;

export function createSessionValue(): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({ v: 1, iat: now, exp: now + SESSION_DAYS * 86400 })).toString("base64url");
  return `${payload}.${hmac(payload, "session")}`;
}

export function verifySessionValue(value: string | undefined | null): boolean {
  if (!value) return false;
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return false;
  try {
    if (!safeEqual(sig, hmac(payload, "session"))) return false;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: number };
    return typeof data.exp === "number" && data.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function sessionCookieOptions(maxAgeSec = SESSION_DAYS * 86400) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSec,
  };
}
