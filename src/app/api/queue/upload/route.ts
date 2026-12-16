import { z } from "zod";
import { HttpError, ok, parseBody, route } from "@/lib/api";
import { addUpload } from "@/lib/queue";
import { planSchedule } from "@/lib/scheduler";

export const dynamic = "force-dynamic";

const Body = z.object({
  url: z.string().url().max(2000),
  pathname: z.string().min(1).max(300),
  title: z.string().max(200).optional(),
});

/** Registers a finished browser upload (the Vercel webhook does the same; duplicates are ignored). */
export const POST = route(async (req: Request) => {
  const body = await parseBody(req, Body);
  const host = new URL(body.url).hostname;
  if (!host.endsWith(".public.blob.vercel-storage.com")) throw new HttpError(400, "Not a Vercel Blob URL");
  const id = await addUpload(body.url, body.pathname, body.title || body.pathname.split("/").pop() || "upload");
  const plan = await planSchedule();
  return ok({ id, scheduled: plan.assigned });
});
