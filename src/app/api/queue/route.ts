import { z } from "zod";
import { ok, parseBody, route } from "@/lib/api";
import { addLinks, listVideos, type VideoStatus } from "@/lib/queue";
import { planSchedule } from "@/lib/scheduler";

export const dynamic = "force-dynamic";

const STATUSES = ["queued", "scheduled", "preparing", "ready", "publishing", "published", "failed", "skipped"] as const;

export const GET = route(async (req: Request) => {
  const url = new URL(req.url);
  const statuses = (url.searchParams.get("status") ?? "")
    .split(",")
    .filter((s): s is VideoStatus => (STATUSES as readonly string[]).includes(s));
  return ok({ videos: await listVideos({ statuses, limit: Number(url.searchParams.get("limit") ?? 100) }) });
});

const Body = z.object({
  links: z.array(z.string().max(2000)).min(1).max(100),
});

export const POST = route(async (req: Request) => {
  const { links } = await parseBody(req, Body);
  const result = await addLinks(links);
  const plan = await planSchedule();
  return ok({ ...result, scheduled: plan.assigned });
});
