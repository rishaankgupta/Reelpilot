import type { Config } from "./config";
import { closeIssue, commentIssue, openTrustedIssues, repo, type Issue } from "./github";
import { errorMessage, log } from "./log";
import { decide, upcomingSlots } from "./scheduler";
import { newVideoId, type Db, type Video } from "./store";
import { fmtLocal } from "./time";
import { identifyLink } from "./youtube";

const URL_RE = /https?:\/\/[^\s<>()"'\]]+/gi;

export function linksIn(text: string): string[] {
  const found = (text.match(URL_RE) ?? []).map((u) => u.replace(/[.,;:!?*_]+$/, ""));
  const own = repo() ? `github.com/${repo().toLowerCase()}` : "\u0000";
  return [...new Set(found)].filter((u) => {
    const lower = u.toLowerCase();
    if (lower.includes("/user-attachments/assets/")) return true; // a video file you dropped into the issue
    return !lower.includes(own) && !/github\.com\/[^/]+\/[^/]+\/(issues|pull)\//.test(lower);
  });
}

export function wantsNow(issue: Pick<Issue, "title" | "body">): boolean {
  return /\bright now\b|\bpost now\b|^\s*now\s*$/im.test(`${issue.title}\n${issue.body}`);
}

function find(db: Db, platform: string, externalId: string) {
  return db.videos.find((v) => v.platform === platform && v.externalId === externalId);
}

export type AddResult = { video: Video; added: boolean; requeued: boolean };

export function addVideo(db: Db, url: string, extra: Partial<Video> & Pick<Video, "origin">): AddResult | null {
  let id;
  try {
    id = identifyLink(url);
    if (isPrivateHost(new URL(id.url).hostname)) return null;
  } catch {
    return null;
  }
  const existing = find(db, id.platform, id.externalId);
  if (existing) {
    // Asking again for a video that failed or was skipped = try it again.
    if ((existing.status === "failed" || existing.status === "skipped") && extra.origin === "issue") {
      Object.assign(existing, { status: "queued", attempts: 0, lastError: undefined, nextAttemptAt: undefined, issue: extra.issue, postNow: extra.postNow, origin: "issue", priority: 1000 });
      return { video: existing, added: false, requeued: true };
    }
    return { video: existing, added: false, requeued: false };
  }
  const video: Video = {
    id: newVideoId(db),
    url: id.url,
    platform: id.platform,
    externalId: id.externalId,
    priority: extra.origin === "issue" ? 1000 : 100,
    status: "queued",
    addedAt: new Date().toISOString(),
    attempts: 0,
    ...extra,
  };
  db.videos.push(video);
  return { video, added: true, requeued: false };
}

function whenText(cfg: Config, db: Db, video: Video, connected: boolean): string {
  if (!connected) return "Instagram isn't connected yet, so it will wait. See STATUS.md for the one setup step left.";
  if (cfg.paused) return "ReelPilot is paused (`paused: true` in reelpilot.yml), so it will wait.";
  if (video.postNow) return "Posting it **right now** (this takes a few minutes).";
  const position = db.videos.filter((v) => v.status === "queued" && !v.postNow).sort((a, b) => b.priority - a.priority || a.addedAt.localeCompare(b.addedAt) || a.id - b.id).findIndex((v) => v.id === video.id);
  const slots = upcomingSlots(cfg, db, Math.max(1, position + 1));
  const at = slots[position];
  if (at && at.getTime() <= Date.now() + 60_000) return "It's next in line: it will be posted within the hour.";
  return at ? `It will be posted around **${fmtLocal(at, cfg.timezone)}** (${cfg.timezone}).` : "It will be posted in the next free time slot.";
}

/** Private/local addresses are never fetched (protects the runner's internal network). */
function isPrivateHost(host: string) {
  if (process.env.REELPILOT_ALLOW_PRIVATE_URLS === "1") return false;
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h === "0.0.0.0" || h === "::1") return true;
  if (/^(fc|fd)[0-9a-f]{2}:/.test(h) || h.startsWith("fe80:")) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/**
 * Reads your open "add a reel" issues: queues every link, replies with the expected posting time.
 * Issues stay open until their videos are posted (then they get the Instagram link and close).
 */
export async function readIssues(db: Db, cfg: Config, connected = true): Promise<{ issues: Issue[] | null; added: number }> {
  let issues: Issue[];
  try {
    issues = await openTrustedIssues();
  } catch (err) {
    log("warn", `Could not read issues: ${errorMessage(err)}`);
    return { issues: null, added: 0 };
  }
  let added = 0;
  for (const issue of issues) {
    const links = linksIn(`${issue.title}\n${issue.body}`);
    const now = wantsNow(issue);
    const fresh: Video[] = [];
    const notes: string[] = [];
    for (const link of links) {
      const res = addVideo(db, link, { origin: "issue", issue: issue.number, postNow: now || undefined });
      if (!res) continue;
      if (res.added || res.requeued) {
        fresh.push(res.video);
        added++;
      } else if (res.video.issue !== issue.number) {
        notes.push(
          res.video.status === "posted"
            ? `Already posted: ${res.video.permalink ?? res.video.url}`
            : `Already in the queue (from ${res.video.issue ? `#${res.video.issue}` : "a channel"}): ${res.video.url}`,
        );
      }
    }
    const key = String(issue.number);
    const known = db.videos.some((v) => v.issue === issue.number);
    if (fresh.length) {
      const lines = [`Got it! Added ${fresh.length === 1 ? "this video" : `${fresh.length} videos`} to the queue.`, whenText(cfg, db, fresh[0], connected), ...notes];
      await commentIssue(issue.number, lines.join("\n\n")).catch((err) => log("warn", `Could not reply to issue #${issue.number}: ${errorMessage(err)}`));
      log("info", `Issue #${issue.number}: queued ${fresh.length} video(s)${now ? " to post right now" : ""}.`);
      db.state.issueComments = { ...(db.state.issueComments ?? {}), [key]: "queued" };
    } else if (!known && db.state.issueComments?.[key] !== "nolink") {
      const msg = notes.length
        ? notes.join("\n\n")
        : "I couldn't find a video link in this issue. Paste a YouTube Shorts / Instagram Reel link (or drop a video file), then edit the issue.";
      await commentIssue(issue.number, msg).catch(() => {});
      db.state.issueComments = { ...(db.state.issueComments ?? {}), [key]: "nolink" };
      if (notes.length) await closeIssue(issue.number, "not_planned").catch(() => {});
    }
  }
  return { issues, added };
}

/** Closing an issue before its video is posted cancels it. */
export function cancelClosedIssues(db: Db, openIssues: Issue[]) {
  const open = new Set(openIssues.map((i) => i.number));
  for (const v of db.videos) {
    if (v.status === "queued" && v.origin === "issue" && v.issue && !open.has(v.issue)) {
      v.status = "skipped";
      v.lastError = `Cancelled: issue #${v.issue} was closed before posting.`;
      log("info", `Video #${v.id} cancelled (issue #${v.issue} closed).`);
    }
  }
}

/** After a post (or a final failure), tell the issue and close it when all its videos are done. */
export async function reportToIssue(db: Db, video: Video) {
  if (!video.issue) return;
  const text =
    video.status === "posted"
      ? `Posted to Instagram: ${video.permalink ?? "(link not available yet)"}`
      : `Could not post ${video.url}\n\nReason: ${video.lastError ?? "unknown"}\n\nOpen a new issue with the link to try again.`;
  await commentIssue(video.issue, text).catch((err) => log("warn", `Could not comment on #${video.issue}: ${errorMessage(err)}`));
  const pending = db.videos.some((v) => v.issue === video.issue && (v.status === "queued" || v.status === "publishing"));
  if (!pending) {
    const anyPosted = db.videos.some((v) => v.issue === video.issue && v.status === "posted");
    await closeIssue(video.issue, anyPosted ? "completed" : "not_planned").catch(() => {});
  }
}

export function nextUpText(cfg: Config, db: Db): string {
  const d = decide(cfg, db, { maxWaitMs: 0 });
  if (d.kind === "none") return d.next ? `${d.reason}; next at ${fmtLocal(d.next, cfg.timezone)}` : d.reason;
  return d.kind === "post" ? "a post is due now" : `next post at ${fmtLocal(d.slot, cfg.timezone)}`;
}
