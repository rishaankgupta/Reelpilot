import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron";
import { dispatchWorker } from "@/lib/github";
import { runTick } from "@/lib/jobs";
import { errorMessage } from "@/lib/log";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Vercel Cron (Hobby plan allows one run per day, see vercel.json).
 * Safety net for the light jobs: token refresh, channel scan, planning, publishing anything
 * already prepared, insights + AI agents. Also nudges the GitHub worker if configured.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runTick({ where: "vercel", publish: true, publishBudgetMs: 180_000, daily: true });
    const worker = await dispatchWorker("tick");
    return NextResponse.json({ ok: true, summary, worker });
  } catch (err) {
    return NextResponse.json({ ok: false, error: errorMessage(err) }, { status: 500 });
  }
}
