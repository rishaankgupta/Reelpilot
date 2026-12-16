import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { HttpError, route } from "@/lib/api";
import { randomToken } from "@/lib/crypto";
import { authorizeUrl, oauthConfigured } from "@/lib/instagram";
import { igRedirectUri } from "@/lib/urls";

export const GET = route(async (req: Request) => {
  if (!oauthConfigured()) {
    throw new HttpError(400, "IG_APP_ID / IG_APP_SECRET are not set. Use 'Paste access token' instead, or add them in Vercel.");
  }
  const state = randomToken(24);
  const jar = await cookies();
  jar.set("rp_oauth_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/instagram",
    maxAge: 600,
  });
  return NextResponse.redirect(authorizeUrl(state, igRedirectUri(req)));
});
