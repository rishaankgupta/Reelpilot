import { z } from "zod";
import { HttpError, ok, parseBody, route } from "@/lib/api";
import { dispatchWorker } from "@/lib/github";
import { getVideo, videoAction } from "@/lib/queue";
import { planSchedule } from "@/lib/scheduler";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Body = z.object({ action: z.enum(["post-now", "retry", "skip", "unskip", "top"]) });

export const POST = route(async (req: Request, ctx: Ctx) => {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Bad id");
  const { action } = await parseBody(req, Body);
  await videoAction(id, action);
  let worker: string | null = null;
  if (action === "post-now") {
    // Wake the worker right away instead of waiting for the next scheduled run (if configured).
    worker = await dispatchWorker("tick");
  } else {
    await planSchedule();
  }
  return ok({ video: await getVideo(id), worker });
});
