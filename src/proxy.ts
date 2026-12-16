import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, verifySessionValue } from "./lib/session";

/**
 * Gatekeeper for the single-owner dashboard.
 * - Pages and APIs need a valid signed session cookie (route handlers check again).
 * - State-changing API calls must come from this site (Origin check against CSRF).
 * - Cron endpoints authenticate with CRON_SECRET inside the handler instead.
 */

const PUBLIC_PATHS = ["/login", "/api/auth/login", "/api/health"];
const PUBLIC_PREFIXES = ["/api/cron/", "/api/upload"];

function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // same-origin fetches from older browsers may omit it; SameSite=Lax cookie still applies
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(req.method);

  if (isApi && mutating && !pathname.startsWith("/api/cron/") && pathname !== "/api/upload" && !sameOrigin(req)) {
    return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
  }
  if (PUBLIC_PATHS.includes(pathname) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) {
    return NextResponse.next();
  }
  let authed = false;
  try {
    authed = verifySessionValue(req.cookies.get(SESSION_COOKIE)?.value);
  } catch {
    authed = false; // APP_SECRET missing: treat as signed out, the login page explains what to set
  }
  if (authed) return NextResponse.next();
  if (isApi) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|svg|jpg|jpeg|webp|ico|txt)$).*)"],
};
