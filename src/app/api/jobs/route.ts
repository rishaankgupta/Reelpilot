import { z } from "zod";
import { ok, parseBody, route } from "@/lib/api";
import { runAgents } from "@/lib/agents";
import { dispatchWorker } from "@/lib/github";
import { syncInsights } from "@/lib/insights";
import { runDaily, runTick } from "@/lib/jobs";
import { publishDue } from "@/lib/pipeline/publish";
import { planSchedule } from "@/lib/scheduler";
import { scanDueSources } from "@/lib/sources";
import { deleteBlob, uploadPublic } from "@/lib/storage";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Body = z.object({
  job: z.enum(["tick", "plan", "scan", "publish", "insights", "agents", "daily", "worker", "blob"]),
});

/** Uploads a tiny public file, reads it back anonymously (like Instagram would), then deletes it. */
async function blobSelfTest() {
  const started = Date.now();
  const { url } = await uploadPublic(`selftest/check.txt`, Buffer.from(`reelpilot ${new Date().toISOString()}`), "text/plain");
  const res = await fetch(url, { cache: "no-store" });
  await deleteBlob(url);
  if (!res.ok) throw new Error(`Uploaded, but the public URL returned HTTP ${res.status}. Is the store public?`);
  return `Blob OK: uploaded, publicly readable, deleted (${Date.now() - started} ms).`;
}

/** Buttons in the dashboard. Everything except "worker" runs right here on Vercel. */
export const POST = route(async (req: Request) => {
  const { job } = await parseBody(req, Body);
  switch (job) {
    case "tick":
      return ok({ result: await runTick({ where: "dashboard", publish: true, publishBudgetMs: 200_000, daily: false }) });
    case "plan":
      return ok({ result: await planSchedule() });
    case "scan":
      return ok({ result: await scanDueSources(0) });
    case "publish":
      return ok({ result: await publishDue({ budgetMs: 240_000 }) });
    case "insights":
      return ok({ result: await syncInsights() });
    case "agents":
      return ok({ result: await runAgents() });
    case "daily":
      return ok({ result: await runDaily(true) });
    case "worker":
      return ok({ result: await dispatchWorker("tick") });
    case "blob":
      return ok({ result: await blobSelfTest() });
  }
});
