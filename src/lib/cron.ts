import { safeEqual } from "./crypto";
import { env } from "./env";

/** Vercel Cron sends "Authorization: Bearer $CRON_SECRET"; external schedulers can send the same header. */
export function cronAuthorized(req: Request): boolean {
  const secret = env.cronSecret;
  if (secret.length < 16) return false;
  const header = req.headers.get("authorization") ?? "";
  return safeEqual(header, `Bearer ${secret}`);
}
