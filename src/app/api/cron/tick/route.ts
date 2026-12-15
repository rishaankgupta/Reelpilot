import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron";
import { db } from "@/lib/db";
import { dispatchWorker } from "@/lib/github";
import { runTick } from "@/lib/jobs";
import { errorMessage } from "@/lib/log";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Optional frequent trigger (e.g. every 15-30 min from cron-job.org or Vercel Schedules) with
 * header "Authorization: Bearer $CRON_SECRET". Publishes prepared reels on time from Vercel and
 * wakes the GitHub worker only when something needs downloading/processing soon.
 */
async function handle(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runTick({ where: "vercel", publish: true, publishBudgetMs: 200_000, daily: true });
    const settings = await getSettings();
    const sql = await db();
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int as n from videos
      where status = 'scheduled' and scheduled_for <= now() + make_interval(hours => ${Math.min(settings.prepareHorizonHours, 6)})
        and (next_attempt_at is null or next_attempt_at <= now())
    `;
    const worker = n > 0 ? await dispatchWorker("tick") : "nothing to prepare";
    return NextResponse.json({ ok: true, summary, needsPreparing: n, worker });
  } catch (err) {
    return NextResponse.json({ ok: false, error: errorMessage(err) }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
