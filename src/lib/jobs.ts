import { runAgents } from "./agents";
import { db } from "./db";
import { refreshTokenIfDue } from "./instagram";
import { syncInsights } from "./insights";
import { errorMessage, logEvent } from "./log";
import { claimOnce, releaseClaim, setMeta } from "./meta";
import { publishDue, type PublishSummary } from "./pipeline/publish";
import { planSchedule } from "./scheduler";
import { getSettings } from "./settings";
import { scanDueSources, type ExtraLister } from "./sources";
import { deleteBlob } from "./storage";
import { localDayBounds } from "./time";

/**
 * Jobs that only need HTTP + the database. They run on Vercel (cron / buttons)
 * and in the worker. Video download/processing lives in pipeline/prepare.ts (worker only).
 */

async function step<T>(name: string, fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    await logEvent("error", "jobs", `${name} failed: ${errorMessage(err)}`);
    return { error: errorMessage(err) };
  }
}

/** Removes leftovers: blobs of finished/failed items, old logs. */
export async function cleanup() {
  const sql = await db();
  const leftovers = await sql<{ id: number; media_url: string | null; upload_blob_url: string | null; status: string }[]>`
    select id, media_url, upload_blob_url, status from videos
    where (media_url is not null and status in ('published', 'failed', 'skipped'))
       or (upload_blob_url is not null and status = 'published')
    limit 200
  `;
  for (const v of leftovers) {
    await deleteBlob(v.media_url);
    if (v.status === "published") await deleteBlob(v.upload_blob_url);
    await sql`update videos set media_url = null where id = ${v.id}`;
  }
  await sql`delete from events where at < now() - interval '30 days'`;
  await sql`delete from agent_reports where created_at < now() - interval '120 days'`;
  return { blobsRemoved: leftovers.length };
}

/** Once per local day: refresh token, sync insights, run AI agents, cleanup. */
export async function runDaily(force = false) {
  const settings = await getSettings();
  const day = localDayBounds(settings.timezone).key;
  if (!force && !(await claimOnce("daily_job", day))) return { skipped: "already ran today" };
  const result: Record<string, unknown> = { day };
  try {
    result.token = await step("token refresh", () => refreshTokenIfDue());
    result.insights = await step("insights sync", () => syncInsights());
    result.agents = await step("agents", () => runAgents());
    result.cleanup = await step("cleanup", () => cleanup());
    await setMeta("daily_last_run", { at: new Date().toISOString(), result });
    await logEvent("info", "jobs", "Daily job finished (insights, AI agents, cleanup)");
    return result;
  } catch (err) {
    await releaseClaim("daily_job");
    throw err;
  }
}

export type TickOptions = {
  where: "vercel" | "worker" | "dashboard";
  publish: boolean;
  publishBudgetMs: number;
  daily: boolean;
  extraLister?: ExtraLister;
  prepare?: () => Promise<unknown>;
};

export async function runTick(opts: TickOptions) {
  const started = Date.now();
  const summary: Record<string, unknown> = { where: opts.where };
  summary.token = await step("token refresh", () => refreshTokenIfDue());
  summary.scan = await step("channel scan", () => scanDueSources(6, opts.extraLister));
  summary.plan = await step("planning", () => planSchedule());
  if (opts.prepare) summary.prepare = await step("prepare", opts.prepare);
  if (opts.publish) {
    summary.publish = (await step("publish", () => publishDue({ budgetMs: opts.publishBudgetMs }))) as PublishSummary;
    // Newly published posts free up planning slots for tomorrow.
    summary.plan2 = await step("planning", () => planSchedule());
  }
  if (opts.daily) summary.daily = await step("daily job", () => runDaily());
  summary.seconds = Math.round((Date.now() - started) / 1000);
  await setMeta(`last_tick_${opts.where}`, { at: new Date().toISOString(), summary });
  return summary;
}
