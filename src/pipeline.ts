import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeCaption } from "./captions";
import type { Config } from "./config";
import { deleteTempFile, githubAvailable, repoIsPublic, uploadTempFile } from "./github";
import {
  containerStatus,
  createDirectUploadContainer,
  createUrlContainer,
  IgApiError,
  publishContainer,
  publishingQuota,
  recentMedia,
  getMedia,
  type Creds,
} from "./instagram";
import { errorMessage, log } from "./log";
import { brandVideo } from "./media/brand";
import { DownloadError, downloadAttachment, downloadLink } from "./media/download";
import type { Db, Video } from "./store";

/**
 * Posting one video, start to finish, inside one run:
 *   download -> brand -> caption -> hand to Instagram -> wait until processed -> publish.
 * The video only ever exists on the runner's temporary disk (deleted when the job ends).
 *
 * Handing the file to Instagram:
 *   "direct"  : upload straight to Instagram's upload server (nothing hosted anywhere)
 *   "release" : a temporary GitHub release file that Instagram downloads, deleted right after
 * The first that works is remembered for next time.
 */

export class StopRun extends Error {}

export type Checkpoint = (message: string) => Promise<void>;

const MAX_ATTEMPTS = 3;
const MAX_BLOCKED_ATTEMPTS = 8;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DRY_RUN = () => process.env.REELPILOT_DRY_RUN === "1";

function fail(video: Video, err: unknown) {
  const blocked = err instanceof DownloadError && err.blocked;
  const permanent = err instanceof DownloadError && err.permanent;
  video.attempts += 1;
  video.lastError = errorMessage(err);
  const limit = blocked ? MAX_BLOCKED_ATTEMPTS : MAX_ATTEMPTS;
  if (permanent || video.attempts >= limit) {
    video.status = "failed";
    video.nextAttemptAt = undefined;
  } else {
    video.status = "queued";
    // Blocked downloads: a later run gets a different GitHub server, which often works.
    video.nextAttemptAt = new Date(Date.now() + (blocked ? 90 : 30) * 60_000).toISOString();
  }
  video.container = undefined;
}

async function waitForContainer(creds: Creds, id: string, maxMs: number) {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const s = DRY_RUN() ? { code: "FINISHED", detail: "" } : await containerStatus(creds, id);
    if (s.code === "FINISHED" || s.code === "PUBLISHED") return s.code;
    if (s.code === "ERROR" || s.code === "EXPIRED") throw new IgApiError(`Instagram could not process the video (${s.detail || s.code})`, 400);
    if (Date.now() > deadline) return "IN_PROGRESS";
    await sleep(10_000);
  }
}

async function findPublished(creds: Creds, video: Video): Promise<string | null> {
  if (!video.caption) return null;
  try {
    const recent = await recentMedia(creds, 10);
    return recent.find((m) => (m.caption ?? "").trim() === video.caption!.trim())?.id ?? null;
  } catch {
    return null;
  }
}

async function finish(creds: Creds, db: Db, video: Video, mediaId: string | null) {
  let permalink: string | undefined;
  if (mediaId && !DRY_RUN()) {
    try {
      permalink = (await getMedia(creds, mediaId)).permalink;
    } catch {
      permalink = undefined;
    }
  }
  if (DRY_RUN()) permalink = `https://www.instagram.com/reel/DRYRUN${video.id}/`;
  const assetId = video.container?.assetId;
  video.status = "posted";
  video.postedAt = new Date().toISOString();
  video.igMediaId = mediaId ?? undefined;
  video.permalink = permalink;
  video.lastError = undefined;
  video.nextAttemptAt = undefined;
  video.container = undefined;
  if (mediaId) {
    db.stats.posts[mediaId] = { igMediaId: mediaId, videoId: video.id, caption: video.caption, permalink, postedAt: video.postedAt, productType: "REELS" };
  }
  await deleteTempFile(assetId);
  log("success", `Posted "${(video.title ?? video.url).slice(0, 70)}" ${permalink ?? ""}`);
}

/**
 * A container created by an earlier run (cancelled or crashed). Never upload the same reel twice:
 * if Instagram says it is already published, just record it.
 */
export async function resumeInFlight(creds: Creds, db: Db, video: Video): Promise<"posted" | "retry" | "pending"> {
  const c = video.container!;
  try {
    const code = await waitForContainer(creds, c.id, 60_000);
    if (code === "PUBLISHED") {
      await finish(creds, db, video, video.igMediaId ?? (await findPublished(creds, video)));
      return "posted";
    }
    if (code === "FINISHED") {
      await finish(creds, db, video, DRY_RUN() ? `dry-${video.id}` : await publishContainer(creds, c.id));
      return "posted";
    }
    return "pending";
  } catch (err) {
    if (err instanceof IgApiError && err.isAuthError) throw new StopRun(err.message);
    if (!(err instanceof IgApiError) || err.status >= 500 || err.isRateLimit) return "pending"; // network hiccup: look again later
    await deleteTempFile(c.assetId);
    fail(video, err);
    return "retry";
  }
}

async function handOver(creds: Creds, db: Db, cfg: Config, video: Video, file: string, checkpoint: Checkpoint): Promise<string> {
  const opts = { caption: video.caption ?? "", shareToFeed: cfg.share_to_feed, coverFrameMs: cfg.cover_frame_ms };
  const methods: ("direct" | "release")[] = db.state.uploadMethod === "release" ? ["release", "direct"] : ["direct", "release"];
  const errors: string[] = [];
  for (const method of methods) {
    if (method === "release" && !(githubAvailable() && (await repoIsPublic()))) {
      errors.push("release: needs a public repository");
      continue;
    }
    let assetId: number | undefined;
    try {
      let containerId: string;
      if (DRY_RUN()) {
        containerId = `dry-${video.id}`;
      } else if (method === "direct") {
        containerId = await createDirectUploadContainer(creds, file, opts);
      } else {
        const temp = await uploadTempFile(file, `reel-${video.id}-${Date.now()}.mp4`);
        assetId = temp.assetId;
        containerId = await createUrlContainer(creds, temp.url, opts);
      }
      video.status = "publishing";
      video.container = { id: containerId, method, createdAt: new Date().toISOString(), assetId };
      await checkpoint(`ReelPilot: uploading #${video.id} to Instagram`); // remember it in case this run is cut short
      const code = await waitForContainer(creds, containerId, 15 * 60_000);
      if (code === "IN_PROGRESS") throw new IgApiError("Instagram is still processing the video after 15 minutes", 504);
      db.state.uploadMethod = method;
      if (code === "PUBLISHED") return (await findPublished(creds, video)) ?? "";
      return DRY_RUN() ? `dry-${video.id}` : await publishContainer(creds, containerId);
    } catch (err) {
      // Instagram already has the video and answered ambiguously (timeout, server error, limits):
      // it may still get published, so keep the container (and temp file) and check again next run.
      const ig = err instanceof IgApiError ? err : null;
      if (video.container && (!ig || ig.status >= 500 || ig.isRateLimit || ig.isAuthError)) throw err;
      await deleteTempFile(assetId);
      video.container = undefined;
      video.status = "queued";
      if (ig && (ig.isAuthError || ig.isRateLimit)) throw err;
      errors.push(`${method}: ${errorMessage(err)}`);
      log("warn", `Upload method "${method}" failed for #${video.id}: ${errorMessage(err)}`);
    }
  }
  throw new Error(`Instagram did not accept the video. ${errors.join(" | ")}`);
}

export async function postVideo(creds: Creds, db: Db, cfg: Config, video: Video, checkpoint: Checkpoint): Promise<"posted" | "failed"> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), `reelpilot-${video.id}-`));
  const started = Date.now();
  try {
    if (!DRY_RUN()) {
      const quota = await publishingQuota(creds);
      if (quota && quota.used >= quota.total) throw new StopRun(`Instagram's API limit is used up (${quota.used}/${quota.total} posts in 24 h).`);
    }
    log("info", `Preparing #${video.id}: ${video.url}`);
    let source: string;
    if (video.platform === "upload") {
      source = await downloadAttachment(video.url, workDir);
    } else {
      const dl = await downloadLink(video.url, video.platform, workDir, { warp: cfg.youtube_via_warp });
      source = dl.file;
      const i = dl.info;
      if (!video.title && i.title && !/^video by /i.test(i.title)) video.title = i.title.slice(0, 300);
      if (!video.title && i.description) video.title = i.description.split("\n")[0].slice(0, 120);
      video.description ??= i.description?.slice(0, 5000);
      video.channelName ??= i.channel ?? i.uploader;
      video.thumbnail ??= i.thumbnail;
      if (i.view_count) video.sourceViews = i.view_count;
      if (!video.tags?.length && i.tags?.length) video.tags = i.tags.slice(0, 30);
    }
    const output = path.join(workDir, "reel.mp4");
    const branded = await brandVideo(source, output, workDir, cfg);
    video.durationS = branded.durationS;
    if (!video.caption) {
      const c = await writeCaption(
        db,
        { title: video.title, description: video.description, tags: video.tags, channelName: video.channelName, platform: video.platform, durationS: branded.durationS },
        cfg.captions,
      );
      video.caption = c.caption;
      video.captionBy = c.by;
    }
    const mediaId = await handOver(creds, db, cfg, video, output, checkpoint);
    await finish(creds, db, video, mediaId || null);
    log("info", `#${video.id} took ${Math.round((Date.now() - started) / 1000)} s (encode ${branded.seconds} s, ${(branded.bytes / 1e6).toFixed(1)} MB).`);
    return "posted";
  } catch (err) {
    if (err instanceof StopRun) throw err;
    if (err instanceof IgApiError && (err.isAuthError || err.isRateLimit)) {
      if (!video.container) video.status = "queued";
      throw new StopRun(err.message);
    }
    if (video.container) {
      // Instagram has the video but answered ambiguously; check it again on the next run.
      video.lastError = errorMessage(err);
      log("warn", `#${video.id}: ${video.lastError} (will check again next run)`);
      return "failed";
    }
    fail(video, err);
    log(video.status === "failed" ? "error" : "warn", `#${video.id}: ${video.lastError}${video.status === "queued" ? " (will retry)" : ""}`);
    return "failed";
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
