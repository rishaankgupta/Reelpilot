import { z } from "zod";
import { HttpError, ok, parseBody, route } from "@/lib/api";
import { db } from "@/lib/db";
import { planSchedule } from "@/lib/scheduler";
import { deleteSource, scanSource, updateSource, type SourceRow } from "@/lib/sources";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = { params: Promise<{ id: string }> };

async function idFrom(ctx: Ctx) {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Bad id");
  return id;
}

const Patch = z.object({
  enabled: z.boolean().optional(),
  backfill: z.boolean().optional(),
  sort: z.enum(["views", "newest"]).optional(),
  min_views: z.number().int().min(0).max(1e10).optional(),
  max_new_per_scan: z.number().int().min(1).max(200).optional(),
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  await updateSource(await idFrom(ctx), await parseBody(req, Patch));
  return ok();
});

export const DELETE = route(async (req: Request, ctx: Ctx) => {
  const removeQueued = new URL(req.url).searchParams.get("removeQueued") === "1";
  await deleteSource(await idFrom(ctx), removeQueued);
  return ok();
});

/** POST = scan this channel now. */
export const POST = route(async (_req: Request, ctx: Ctx) => {
  const id = await idFrom(ctx);
  const sql = await db();
  const rows = await sql<SourceRow[]>`select * from sources where id = ${id}`;
  if (!rows[0]) throw new HttpError(404, "Not found");
  const scan = await scanSource(rows[0]);
  const plan = await planSchedule();
  return ok({ scan, scheduled: plan.assigned });
});
