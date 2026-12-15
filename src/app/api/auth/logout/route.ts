import { cookies } from "next/headers";
import { ok, route } from "@/lib/api";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

export const POST = route(
  async () => {
    const jar = await cookies();
    jar.set(SESSION_COOKIE, "", sessionCookieOptions(0));
    return ok();
  },
  { auth: false },
);
