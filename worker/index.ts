/**
 * ReelPilot worker — does the heavy lifting the Vercel app cannot (yt-dlp + ffmpeg).
 *
 * Runs in GitHub Actions on a schedule (see .github/workflows/reelpilot-worker.yml),
 * or on your own computer:  npm run worker -- loop
 *
 *   npm run worker -- tick            full cycle: scan, plan, prepare, publish, daily job
 *   npm run worker -- prepare         only download + brand + upload what is due soon
 *   npm run worker -- publish         only publish what is ready and due
 *   npm run worker -- daily           insights sync + AI agents (forced)
 *   npm run worker -- scan            scan all YouTube channels now
 *   npm run worker -- loop [minutes]  run "tick" forever (default every 20 minutes)
 *   npm run worker -- doctor          check configuration and tools
 *   npm run worker -- brand <in> <out>  brand a local file with your current settings
 */
import { existsSync } from "node:fs";

for (const file of [".env.local", ".env"]) {
  if (existsSync(file)) {
    try {
      process.loadEnvFile(file);
    } catch {
      // ignore malformed env files; real env vars still apply
    }
  }
}

const TICK_BUDGET_MS = Number(process.env.WORKER_BUDGET_MINUTES || 25) * 60_000;

async function tick() {
  const [{ runTick }, { prepareDue }, { listShortsWithYtDlp }] = await Promise.all([
    import("../src/lib/jobs"),
    import("../src/lib/pipeline/prepare"),
    import("../src/lib/media/download"),
  ]);
  const started = Date.now();
  return runTick({
    where: "worker",
    publish: true,
    publishBudgetMs: 8 * 60_000,
    daily: true,
    extraLister: listShortsWithYtDlp,
    prepare: () => prepareDue({ budgetMs: Math.max(5 * 60_000, TICK_BUDGET_MS - (Date.now() - started) - 9 * 60_000) }),
  });
}

async function doctor() {
  const { configSummary } = await import("../src/lib/env");
  const { db } = await import("../src/lib/db");
  const { ffmpegPath, ffmpegFilters, run, ytDlpPath } = await import("../src/lib/media/tools");
  const { providerSummary } = await import("../src/lib/llm");
  const { getAccountPublic } = await import("../src/lib/instagram");
  const cfg = configSummary();
  const lines: [string, boolean, string][] = [];
  lines.push(["DATABASE_URL", cfg.database, cfg.database ? "set" : "missing"]);
  lines.push(["APP_SECRET (32+ chars, same as Vercel)", cfg.appSecret, cfg.appSecret ? "set" : "missing/too short"]);
  lines.push(["BLOB_READ_WRITE_TOKEN", cfg.blob, cfg.blob ? "set" : "missing (needed to hand videos to Instagram)"]);
  try {
    const sql = await db();
    await sql`select 1`;
    lines.push(["Database connection", true, "ok"]);
    const acct = await getAccountPublic();
    lines.push(["Instagram account", Boolean(acct), acct ? `@${acct.username} (${acct.status})` : "not connected"]);
  } catch (err) {
    lines.push(["Database connection", false, err instanceof Error ? err.message : String(err)]);
  }
  try {
    const ff = await ffmpegPath();
    const v = await run(ff, ["-hide_banner", "-version"], { timeoutMs: 20_000 });
    const filters = await ffmpegFilters();
    lines.push(["ffmpeg", v.code === 0, `${v.stdout.split("\n")[0].slice(0, 60)}; overlay=${filters.has("overlay")}`]);
  } catch (err) {
    lines.push(["ffmpeg", false, err instanceof Error ? err.message : String(err)]);
  }
  try {
    const y = await ytDlpPath();
    const v = await run(y, ["--version"], { timeoutMs: 30_000 });
    lines.push(["yt-dlp", v.code === 0, v.stdout.trim() || v.stderr.slice(0, 80)]);
  } catch (err) {
    lines.push(["yt-dlp", false, err instanceof Error ? err.message : String(err)]);
  }
  lines.push(["Node.js >= 22 (yt-dlp JS runtime)", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node]);
  const providers = providerSummary();
  lines.push(["AI providers (in fallback order)", providers.length > 0, providers.map((p) => p.id).join(", ") || "none (templates only)"]);
  lines.push(["YTDLP_COOKIES", Boolean(process.env.YTDLP_COOKIES), process.env.YTDLP_COOKIES ? "set" : "not set (YouTube may block cloud IPs)"]);
  for (const [name, ok, detail] of lines) console.log(`${ok ? "✔" : "✘"} ${name.padEnd(42)} ${detail}`);
}

async function main() {
  const [cmd = "tick", ...args] = process.argv.slice(2);
  // Before the secrets are added, scheduled runs should not fail (and email you) every hour.
  if (cmd !== "doctor" && !(process.env.DATABASE_URL || process.env.POSTGRES_URL)) {
    console.log("ReelPilot is not configured yet: add DATABASE_URL, APP_SECRET and BLOB_READ_WRITE_TOKEN as GitHub Actions secrets (see README, step 4). Skipping.");
    return;
  }
  const { closeDb } = await import("../src/lib/db");
  try {
    switch (cmd) {
      case "tick": {
        console.log(JSON.stringify(await tick(), null, 2));
        break;
      }
      case "prepare": {
        const { prepareDue } = await import("../src/lib/pipeline/prepare");
        const { planSchedule } = await import("../src/lib/scheduler");
        await planSchedule();
        console.log(await prepareDue({ budgetMs: TICK_BUDGET_MS, maxItems: Number(args[0] || 6) }));
        break;
      }
      case "publish": {
        const { publishDue } = await import("../src/lib/pipeline/publish");
        console.log(await publishDue({ budgetMs: 10 * 60_000 }));
        break;
      }
      case "daily": {
        const { runDaily } = await import("../src/lib/jobs");
        console.log(JSON.stringify(await runDaily(true), null, 2));
        break;
      }
      case "scan": {
        const { scanDueSources } = await import("../src/lib/sources");
        const { listShortsWithYtDlp } = await import("../src/lib/media/download");
        console.log(await scanDueSources(0, listShortsWithYtDlp));
        break;
      }
      case "agents": {
        const { runAgents } = await import("../src/lib/agents");
        console.log(await runAgents());
        break;
      }
      case "loop": {
        const minutes = Math.max(5, Number(args[0] || 20));
        console.log(`ReelPilot worker loop: running every ${minutes} minutes. Press Ctrl+C to stop.`);
        for (;;) {
          try {
            console.log(JSON.stringify(await tick()));
          } catch (err) {
            console.error("tick failed:", err instanceof Error ? err.message : err);
          }
          await new Promise((r) => setTimeout(r, minutes * 60_000));
        }
      }
      case "doctor": {
        await doctor();
        break;
      }
      case "brand": {
        const [input, output] = args;
        if (!input || !output) throw new Error("Usage: npm run worker -- brand <input.mp4> <output.mp4>");
        const { brandVideo } = await import("../src/lib/media/brand");
        const { getSettings } = await import("../src/lib/settings");
        const { mkdtemp } = await import("node:fs/promises");
        const os = await import("node:os");
        const path = await import("node:path");
        const s = await getSettings();
        const dir = await mkdtemp(path.join(os.tmpdir(), "reelpilot-brand-"));
        console.log(
          await brandVideo(input, output, dir, {
            overlayPngDataUrl: s.branding.overlayPng,
            fit: s.branding.fit,
            loudnorm: s.branding.loudnorm,
            brandingEnabled: s.branding.enabled,
          }),
        );
        break;
      }
      default:
        throw new Error(`Unknown command "${cmd}". Try: tick, prepare, publish, daily, scan, agents, loop, doctor, brand`);
    }
  } finally {
    await closeDb().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
