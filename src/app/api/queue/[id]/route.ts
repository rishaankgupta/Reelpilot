import { z } from "zod";
import { HttpError, ok, parseBody, route } from "@/lib/api";
import { deleteVideo, getVideo, setSchedule, updateCaption } from "@/lib/queue";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function idFrom(ctx: Ctx) {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Bad id");
  return id;
}

export const GET = route(async (_req: Request, ctx: Ctx) => {
  const video = await getVideo(await idFrom(ctx));
  if (!video) throw new HttpError(404, "Not found");
  return ok({ video });
});

const Patch = z.object({
  caption: z.string().max(2200).optional(),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const id = await idFrom(ctx);
  const body = await parseBody(req, Patch);
  if (body.caption !== undefined) await updateCaption(id, body.caption);
  if (body.scheduledFor !== undefined) {
    const when = body.scheduledFor ? new Date(body.scheduledFor) : null;
    if (when && when.getTime() < Date.now() - 60_000) throw new HttpError(400, "Pick a time in the future (or use Post now).");
    await setSchedule(id, when);
  }
  return ok({ video: await getVideo(id) });
});

export const DELETE = route(async (_req: Request, ctx: Ctx) => {
  await deleteVideo(await idFrom(ctx));
  return ok();
});
