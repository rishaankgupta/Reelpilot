import { env } from "./env";

/** Base URL from request headers (used when APP_URL / VERCEL_PROJECT_PRODUCTION_URL are not set). */
export function baseFromHeaders(h: Headers): string {
  if (env.appUrl) return env.appUrl;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

/** Base URL used for the Instagram OAuth redirect. Must match the URI saved in the Meta dashboard. */
export function appBaseUrl(req: Request): string {
  return baseFromHeaders(req.headers);
}

export function igRedirectUri(req: Request) {
  return `${appBaseUrl(req)}/api/instagram/callback`;
}
