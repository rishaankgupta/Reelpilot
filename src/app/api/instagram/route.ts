import { z } from "zod";
import { ok, parseBody, route } from "@/lib/api";
import { connectWithToken, disconnectAccount, getAccountPublic } from "@/lib/instagram";
import { logEvent } from "@/lib/log";

export const dynamic = "force-dynamic";

export const GET = route(async () => ok({ account: await getAccountPublic() }));

const Body = z.object({ token: z.string().min(20).max(2000) });

export const POST = route(async (req: Request) => {
  const { token } = await parseBody(req, Body);
  const profile = await connectWithToken(token);
  await logEvent("success", "instagram", `Connected @${profile.username ?? profile.user_id} with a pasted token`);
  return ok({ account: await getAccountPublic() });
});

export const DELETE = route(async () => {
  await disconnectAccount();
  await logEvent("info", "instagram", "Instagram account disconnected");
  return ok();
});
