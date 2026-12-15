import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/api";
import { safeEqual } from "@/lib/crypto";
import { exchangeCodeForToken, exchangeForLongLived, saveAccount } from "@/lib/instagram";
import { errorMessage, logEvent } from "@/lib/log";
import { appBaseUrl, igRedirectUri } from "@/lib/urls";

export const dynamic = "force-dynamic";

function back(req: Request, params: Record<string, string>) {
  const url = new URL("/settings", appBaseUrl(req));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return NextResponse.redirect(url);
}

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.redirect(new URL("/login", appBaseUrl(req)));
  const url = new URL(req.url);
  const jar = await cookies();
  const expected = jar.get("rp_oauth_state")?.value ?? "";
  jar.set("rp_oauth_state", "", { path: "/api/instagram", maxAge: 0 });

  const error = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (error) return back(req, { ig: "error", message: error.slice(0, 200) });

  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!expected || !state || !safeEqual(state, expected)) return back(req, { ig: "error", message: "Login expired, please try again." });
  if (!code) return back(req, { ig: "error", message: "Instagram did not return a code." });

  try {
    const short = await exchangeCodeForToken(code, igRedirectUri(req));
    const long = await exchangeForLongLived(short.accessToken);
    const profile = await saveAccount(long.accessToken, long.expiresIn, "oauth");
    await logEvent("success", "instagram", `Connected @${profile.username ?? profile.user_id} via Instagram login`);
    return back(req, { ig: "connected" });
  } catch (err) {
    await logEvent("error", "instagram", `Instagram login failed: ${errorMessage(err)}`);
    return back(req, { ig: "error", message: errorMessage(err).slice(0, 200) });
  }
}
