import { z } from "zod";
import { ok, parseBody, route } from "@/lib/api";
import { planSchedule } from "@/lib/scheduler";
import { addSource, listSources, scanSource } from "@/lib/sources";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export const GET = route(async () => ok({ sources: await listSources() }));

const Body = z.object({
  input: z.string().min(2).max(300),
  backfill: z.boolean().default(true),
  sort: z.enum(["views", "newest"]).default("views"),
  minViews: z.number().int().min(0).max(1e10).default(0),
  maxNewPerScan: z.number().int().min(1).max(200).default(25),
});

export const POST = route(async (req: Request) => {
  const body = await parseBody(req, Body);
  const source = await addSource(body.input, body);
  let scan: Awaited<ReturnType<typeof scanSource>> | { error: string };
  try {
    scan = await scanSource(source);
  } catch (err) {
    scan = { error: err instanceof Error ? err.message : String(err) };
  }
  const plan = await planSchedule();
  return ok({ source, scan, scheduled: plan.assigned });
});
