import { appendFile, readFile } from "node:fs/promises";
import { runAgents } from "./agents";
import { aiDescription } from "./ai/llm";
import { localAi, localAiSupported, stopLocalAi } from "./ai/local";
import { scanChannels } from "./channels";
import { loadConfig, type Config } from "./config";
import { commitAndPush } from "./git";
import { cleanupTempFiles, githubAvailable, keepScheduleAlive, repoIsPublic } from "./github";
import { syncInsights } from "./insights";
import { fetchProfile, IgApiError, type Creds } from "./instagram";
import { attachLog, errorMessage, log } from "./log";
import { ffmpegPath, run, ytDlpPath } from "./media/tools";
import { stopWarp, warpProxy } from "./media/warp";
import { postVideo, resumeInFlight, StopRun } from "./pipeline";
import { addVideo, cancelClosedIssues, readIssues, reportToIssue } from "./queue";
import { decide, readyQueue } from "./scheduler";
import { renderStatus } from "./status";
import { DATA_DIR, loadDb, saveDb, writeIfChanged, type Db } from "./store";
import { currentToken, refreshTokenIfDue, secretToken } from "./token";
import { localDay } from "./time";

const STATUS_FILE = "STATUS.md";
const SAVED_PATHS = [DATA_DIR, STATUS_FILE];
const MAX_WAIT_MS = 55 * 60_000;
const DRY_RUN = process.env.REELPILOT_DRY_RUN === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Ctx = { db: Db; cfg: Config; creds: Creds | null; problems: string[]; warnings: string[]; summary: string[] };

const stamp = /^_Updated .*_$/m;

async function persist(ctx: Ctx, message: string) {
  const next = renderStatus(ctx.db, ctx.cfg, ctx.problems, ctx.warnings);
  const old = await readFile(STATUS_FILE, "utf8").catch(() => "");
  // Only the "Updated" time changed: don't rewrite (no commit for idle runs).
  if (old.replace(stamp, "") !== next.replace(stamp, "")) await writeIfChanged(STATUS_FILE, next);
  await saveDb(ctx.db);
  const result = await commitAndPush(SAVED_PATHS, message);
  if (result === "failed") console.error("Could not save the database to the repository this time; it will be retried next run.");
}

async function connectInstagram(ctx: Ctx) {
  if (DRY_RUN) {
    ctx.creds = { token: "dry-run", userId: "dry-run" };
    return;
  }
  if (!secretToken()) {
    ctx.problems.push(
      "**Setup needed:** add your Instagram token as a secret named `INSTAGRAM_TOKEN` (repository Settings → Secrets and variables → Actions → New repository secret). See README step 2.",
    );
    return;
  }
  try {
    let token = await currentToken(ctx.db);
    token = await refreshTokenIfDue(ctx.db, token);
    const profile = await fetchProfile(token);
    const known = ctx.db.state.account;
    // Follower counts are refreshed by the daily sync; updating them every hour would commit every hour.
    if (!known || known.userId !== profile.userId || known.username !== profile.username || known.accountType !== profile.accountType) {
      ctx.db.state.account = { ...known, ...profile, checkedAt: new Date().toISOString() };
    }
    if (profile.accountType && !/business|creator|media_creator/i.test(profile.accountType)) {
      ctx.problems.push(`Your Instagram account type is ${profile.accountType}. Switch it to a Professional account (Creator or Business) in the Instagram app.`);
      return;
    }
    ctx.creds = { token, userId: profile.userId };
  } catch (err) {
    const auth = err instanceof IgApiError && err.isAuthError;
    ctx.problems.push(
      auth
        ? `**Instagram rejected the token** (${errorMessage(err)}). Generate a new one (README step 2) and replace the \`INSTAGRAM_TOKEN\` secret.`
        : `Could not reach Instagram: ${errorMessage(err)}`,
    );
  }
}

async function dailyJob(ctx: Ctx) {
  if (!ctx.creds) return; // nothing to measure until Instagram is connected
  const today = localDay(ctx.cfg.timezone);
  if (ctx.db.state.lastDaily === today) return;
  ctx.db.state.lastDaily = today;
  if (ctx.creds && !DRY_RUN) {
    try {
      await syncInsights(ctx.creds, ctx.db, ctx.cfg);
    } catch (err) {
      log("warn", `Could not read Instagram stats: ${errorMessage(err)}`);
    }
  }
  await runAgents(ctx.db, ctx.cfg, DRY_RUN ? null : ctx.creds);
  ctx.summary.push("Daily stats and AI agent reports updated.");
  if (!ctx.db.state.lastKeepAlive || Date.now() - new Date(ctx.db.state.lastKeepAlive).getTime() > 7 * 86_400_000) {
    if (await keepScheduleAlive()) ctx.db.state.lastKeepAlive = new Date().toISOString();
  }
}

async function postOne(ctx: Ctx, video: Parameters<typeof postVideo>[3]) {
  const result = await postVideo(ctx.creds!, ctx.db, ctx.cfg, video, (m) => persist(ctx, m));
  if (video.status === "posted" || video.status === "failed") await reportToIssue(ctx.db, video);
  await persist(ctx, result === "posted" ? `ReelPilot: posted #${video.id}` : `ReelPilot: #${video.id} ${video.status}`);
  return result;
}

/** Posts everything you asked for "right now" (does not count toward reels_per_day). */
async function postNowRequests(ctx: Ctx) {
  for (const v of ctx.db.videos.filter((x) => x.status === "queued" && x.postNow && (!x.nextAttemptAt || new Date(x.nextAttemptAt) <= new Date()))) {
    const r = await postOne(ctx, v);
    ctx.summary.push(`${r === "posted" ? "Posted" : "Could not post"} #${v.id} (right-now request).`);
  }
}

async function scheduledPosting(ctx: Ctx) {
  const maxWait = (await repoIsPublic()) ? MAX_WAIT_MS : 0; // waiting costs Actions minutes in private repos
  let decision = decide(ctx.cfg, ctx.db, { maxWaitMs: maxWait });
  if (decision.kind === "wait") {
    await dailyJob(ctx); // use the waiting time
    await persist(ctx, "ReelPilot: update");
    const until = decision.slot.getTime();
    log("info", `Waiting until ${decision.slot.toISOString()} to post on time.`);
    while (Date.now() < until) {
      await sleep(Math.min(120_000, until - Date.now()));
      // Stay responsive: a "right now" issue opened while waiting is handled immediately.
      const { added } = await readIssues(ctx.db, ctx.cfg, true);
      if (added) await postNowRequests(ctx);
    }
    decision = decide(ctx.cfg, ctx.db, { maxWaitMs: 0 });
  }
  if (decision.kind !== "post") {
    if (decision.kind === "none") ctx.summary.push(`No post this run: ${decision.reason}.`);
    return;
  }
  // Try up to 3 videos for this slot (e.g. if one cannot be downloaded).
  for (let tries = 0; tries < 3; tries++) {
    const next = readyQueue(ctx.db)[0];
    if (!next) {
      ctx.summary.push("A post was due, but the queue is empty.");
      return;
    }
    if ((await postOne(ctx, next)) === "posted") {
      ctx.summary.push(`Posted #${next.id}: ${next.permalink ?? ""}`);
      return;
    }
  }
}

async function runOnce() {
  const { config: cfg, warnings } = await loadConfig();
  const db = await loadDb();
  attachLog(db);
  const ctx: Ctx = { db, cfg, creds: null, problems: [], warnings, summary: [] };
  try {
    if (githubAvailable()) await cleanupTempFiles().catch(() => 0);
    await connectInstagram(ctx);
    const { issues, added } = await readIssues(db, cfg, Boolean(ctx.creds));
    if (issues) cancelClosedIssues(db, issues);
    if (added) ctx.summary.push(`Queued ${added} new video(s) from issues.`);
    // Test hook (used by the dry-run check on GitHub): links to post right away.
    for (const link of (process.env.REELPILOT_TEST_LINKS ?? "").split(/[\s,]+/).filter(Boolean)) addVideo(db, link, { origin: "manual", postNow: true });
    await scanChannels(db, cfg);
    await persist(ctx, "ReelPilot: queue updated");

    if (ctx.creds && !cfg.paused) {
      for (const v of db.videos.filter((x) => x.status === "publishing" && x.container)) {
        await resumeInFlight(ctx.creds, db, v);
        if (v.status === "posted" || v.status === "failed") await reportToIssue(db, v);
      }
      await postNowRequests(ctx);
      await scheduledPosting(ctx);
    } else if (cfg.paused) {
      ctx.summary.push("Paused (paused: true in reelpilot.yml).");
    }
    await dailyJob(ctx);
  } catch (err) {
    if (err instanceof StopRun) {
      ctx.problems.push(`Posting stopped for now: ${errorMessage(err)}`);
      log("error", `Stopped: ${errorMessage(err)}`);
    } else {
      log("error", `Run failed: ${errorMessage(err)}`);
      ctx.problems.push(`The last run hit an error: ${errorMessage(err)}`);
    }
  } finally {
    stopLocalAi();
    await stopWarp();
    await persist(ctx, "ReelPilot: update");
    if (process.env.GITHUB_STEP_SUMMARY) {
      const lines = ["### ReelPilot run", ...ctx.summary.map((s) => `- ${s}`), ...[...ctx.problems, ...ctx.warnings].map((p) => `- ⚠️ ${p}`)];
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`).catch(() => {});
    }
    for (const s of ctx.summary) console.log(`• ${s}`);
    for (const p of [...ctx.problems, ...ctx.warnings]) console.log(`! ${p}`);
  }
}

/** Checks the setup and prints what works (Actions → ReelPilot → Run workflow → task: doctor). */
async function doctor() {
  const { config, warnings } = await loadConfig();
  const check = (ok: boolean, name: string, detail: string) => console.log(`${ok ? "✔" : "✘"} ${name.padEnd(28)} ${detail}`);
  check(warnings.length === 0, "reelpilot.yml", warnings.length ? warnings.join(" | ") : `ok (${config.reels_per_day}/day, ${config.timezone})`);
  const token = secretToken();
  check(Boolean(token), "INSTAGRAM_TOKEN secret", token ? "set" : "missing (README step 2)");
  if (token) {
    try {
      const db = await loadDb();
      const p = await fetchProfile(await currentToken(db));
      check(true, "Instagram", `@${p.username} (${p.accountType ?? "?"}, ${p.followers ?? "?"} followers)`);
    } catch (err) {
      check(false, "Instagram", errorMessage(err));
    }
  }
  const ff = await run(await ffmpegPath(), ["-hide_banner", "-version"], { timeoutMs: 20_000 }).catch(() => null);
  check(ff?.code === 0, "ffmpeg", ff?.stdout.split("\n")[0].slice(0, 50) ?? "missing");
  const yt = await run(await ytDlpPath(), ["--version"], { timeoutMs: 60_000 }).catch(() => null);
  check(yt?.code === 0, "yt-dlp", yt?.stdout.trim() ?? "missing");
  const warp = await warpProxy();
  check(Boolean(warp), "WARP route for YouTube", warp ? "connected" : "could not connect (YouTube downloads may fail this run)");
  await stopWarp();
  if (localAiSupported()) {
    const ai = await localAi();
    check(Boolean(ai), "AI", ai ? aiDescription() : "built-in model could not start");
    stopLocalAi();
  } else {
    check(false, "AI", "built-in model needs Linux x64 (GitHub's runner); templates will be used here");
  }
  check(githubAvailable(), "GitHub access", githubAvailable() ? `${process.env.GITHUB_REPOSITORY}` : "not running in GitHub Actions");
}

const cmd = process.argv[2] === "doctor" ? "doctor" : "run";
(cmd === "doctor" ? doctor() : runOnce()).catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exitCode = 1;
});
