import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import { HttpError, ok, parseBody, route } from "@/lib/api";
import { hmac, safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { getMeta, setMeta } from "@/lib/meta";
import { createSessionValue, SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

const Body = z.object({ password: z.string().min(1).max(500) });
const WINDOW_MS = 15 * 60_000;
const MAX_FAILURES = 10;

/** Failed attempts are tracked per (hashed) client IP, so a stranger cannot lock the owner out. */
function clientKey(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  return createHash("sha256").update(ip).digest("base64url").slice(0, 16);
}

export const POST = route(
  async (req: Request) => {
    const expected = env.dashboardPassword;
    if (expected.length < 10) {
      throw new HttpError(503, "Set DASHBOARD_PASSWORD (at least 10 characters) in your Vercel environment variables.");
    }
    const key = clientKey(req);
    const all = await getMeta<Record<string, number[]>>("login_failures", {});
    const now = Date.now();
    const pruned: Record<string, number[]> = {};
    for (const [k, times] of Object.entries(all && typeof all === "object" ? all : {})) {
      const recent = (Array.isArray(times) ? times : []).filter((t) => now - t < WINDOW_MS);
      if (recent.length) pruned[k] = recent;
    }
    if ((pruned[key]?.length ?? 0) >= MAX_FAILURES) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");

    const { password } = await parseBody(req, Body);
    // Compare HMACs so the comparison is constant-time regardless of length.
    if (!safeEqual(hmac(password, "login"), hmac(expected, "login"))) {
      pruned[key] = [...(pruned[key] ?? []), now];
      await setMeta("login_failures", pruned);
      await new Promise((r) => setTimeout(r, 600));
      throw new HttpError(401, "Wrong password");
    }
    delete pruned[key];
    await setMeta("login_failures", pruned);
    const jar = await cookies();
    jar.set(SESSION_COOKIE, createSessionValue(), sessionCookieOptions());
    return ok();
  },
  { auth: false },
);
