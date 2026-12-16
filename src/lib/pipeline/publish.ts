import { randomUUID } from "node:crypto";
import { db } from "../db";
import {
  createReelContainer,
  getContainerStatus,
  getCredentials,
  getMedia,
  IgApiError,
  listRecentMedia,
  markAccountError,
  publishContainer,
  publishingQuota,
} from "../instagram";
import { errorMessage, logEvent } from "../log";
import { postsToday } from "../scheduler";
import { getSettings } from "../settings";
import { deleteBlob } from "../storage";
import type { VideoRow } from "../queue";

/**
 * Publishing is a small resumable state machine, so it works both in a long-running
 * worker and in short serverless invocations:
 *   ready --(create container from the public video URL)--> publishing
 *   publishing --(container FINISHED)--> media_publish --> published
 *
 * Duplicate-post safety:
 *  - a run must hold the row lock (locked_by) before touching an item;
 *  - once a container exists it is only abandoned when Instagram reports it ERROR/EXPIRED,
 *    so an ambiguous media_publish failure can never lead to a second upload of the same reel.
 */

const MAX_ATTEMPTS = 3;
const LOCK_MINUTES = 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Creds = Awaited<ReturnType<typeof getCredentials>>;
type DriveResult = "published" | "pending" | "failed";

async function claim(id: number, status: "ready" | "publishing", runId: string): Promise<VideoRow | null> {
  const sql = await db();
  // Claiming a "ready" item moves it to "publishing"; claiming a "publishing" item just takes the lock.
  const rows = await sql<VideoRow[]>`
    update videos set locked_at = now(), locked_by = ${runId}, updated_at = now(), status = 'publishing'
    where id = ${id} and status = ${status}
      and (locked_by is null or locked_by = ${runId} or locked_at < now() - make_interval(mins => ${LOCK_MINUTES}))
    returning *
  `;
  return rows[0] ?? null;
}

async function release(id: number, runId: string) {
  const sql = await db();
  await sql`update videos set locked_by = null, locked_at = null where id = ${id} and locked_by = ${runId}`;
}

async function markPublished(creds: Creds, video: VideoRow, knownMediaId: string | null) {
  const sql = await db();
  let mediaId = knownMediaId;
  if (!mediaId && video.caption) {
    // The publish response was lost: find the new reel among the latest posts by its caption.
    try {
      const recent = await listRecentMedia(creds, 10);
      mediaId = recent.find((m) => (m.caption ?? "").trim() === video.caption!.trim())?.id ?? null;
    } catch {
      mediaId = null;
    }
  }
  let media: Awaited<ReturnType<typeof getMedia>> | null = null;
  if (mediaId) {
    try {
      media = await getMedia(creds, mediaId);
    } catch {
      // the reel is live; the permalink is only cosmetic
    }
  }
  const permalink = media?.permalink ?? null;
  await sql`
    update videos set status = 'published', ig_media_id = coalesce(${mediaId}, ig_media_id),
      ig_permalink = coalesce(${permalink}, ig_permalink), published_at = coalesce(published_at, now()),
      locked_at = null, locked_by = null, error = null, next_attempt_at = null, updated_at = now()
    where id = ${video.id} and status = 'publishing'
  `;
  if (mediaId) {
    await sql`
      insert into ig_posts (ig_media_id, video_id, caption, media_type, media_product_type, permalink, thumbnail_url, posted_at)
      values (${mediaId}, ${video.id}, ${video.caption}, ${media?.media_type ?? "VIDEO"}, ${media?.media_product_type ?? "REELS"},
        ${permalink}, ${media?.thumbnail_url ?? video.thumbnail_url}, now())
      on conflict (ig_media_id) do update set video_id = excluded.video_id
    `;
  }
  await deleteBlob(video.media_url);
  if (video.origin === "upload") await deleteBlob(video.upload_blob_url);
  await sql`update videos set media_url = null where id = ${video.id}`;
  await logEvent("success", "publish", `Published "${(video.title ?? "reel").slice(0, 80)}" ${permalink ?? ""}`, {
    videoId: video.id,
    data: { mediaId, permalink },
  });
}

/** No container exists (creation failed or the old one expired): back to "ready", or give up. */
async function backToReady(video: VideoRow, message: string, opts: { retryInMin?: number; permanent?: boolean; countAttempt?: boolean } = {}) {
  const sql = await db();
  const attempts = video.attempts + (opts.countAttempt === false ? 0 : 1);
  const giveUp = opts.permanent || attempts >= MAX_ATTEMPTS;
  await sql`
    update videos set status = ${giveUp ? "failed" : "ready"}, attempts = ${attempts},
      ig_container_id = null, container_created_at = null, locked_at = null, locked_by = null,
      next_attempt_at = ${giveUp ? null : new Date(Date.now() + (opts.retryInMin ?? 30) * 60_000)},
      error = ${message.slice(0, 1000)}, updated_at = now()
    where id = ${video.id} and status = 'publishing'
  `;
  await logEvent(giveUp ? "error" : "warn", "publish", `${giveUp ? "Gave up on" : "Will retry"} #${video.id}: ${message}`, {
    videoId: video.id,
  });
}

/** A container exists: keep it (it is valid for 24h) and look at it again later. */
async function keepInFlight(video: VideoRow, message: string, retryInMin: number, countAttempt: boolean) {
  const sql = await db();
  const attempts = video.attempts + (countAttempt ? 1 : 0);
  if (countAttempt && attempts >= MAX_ATTEMPTS) {
    await sql`
      update videos set status = 'failed', attempts = ${attempts}, locked_at = null, locked_by = null,
        error = ${`${message} (container ${video.ig_container_id} kept; use Retry to upload again)`.slice(0, 1000)}, updated_at = now()
      where id = ${video.id} and status = 'publishing'
    `;
    await logEvent("error", "publish", `Gave up on #${video.id}: ${message}`, { videoId: video.id });
    return;
  }
  await sql`
    update videos set attempts = ${attempts}, locked_at = null, locked_by = null,
      next_attempt_at = ${new Date(Date.now() + retryInMin * 60_000)}, error = ${message.slice(0, 1000)}, updated_at = now()
    where id = ${video.id} and status = 'publishing'
  `;
  await logEvent("warn", "publish", `#${video.id}: ${message} — will check again in ${retryInMin} min`, { videoId: video.id });
}

/** Returns true when the error means "stop publishing for this run" (auth problem / rate limit). */
async function accountLevelError(err: unknown): Promise<boolean> {
  if (err instanceof IgApiError && err.isAuthError) {
    await markAccountError(err.message, true);
    await logEvent("error", "publish", `Instagram token rejected — reconnect your account in Settings. (${err.message})`);
    return true;
  }
  if (err instanceof IgApiError && err.isRateLimit) {
    await logEvent("warn", "publish", `Instagram rate/publishing limit hit; retrying later. (${err.message})`);
    return true;
  }
  return false;
}

/** Polls one in-flight container until it is published, fails, or the time budget runs out. */
async function driveContainer(creds: Creds, video: VideoRow, deadline: number, runId: string): Promise<DriveResult> {
  for (;;) {
    let status;
    try {
      status = await getContainerStatus(creds, video.ig_container_id!);
    } catch (err) {
      const stop = await accountLevelError(err);
      await keepInFlight(video, `Could not read container status: ${errorMessage(err)}`, stop ? 60 : 10, !stop);
      return "failed";
    }
    if (status.code === "PUBLISHED") {
      // media_publish went through earlier but we never recorded it (crash/timeout). Never publish twice.
      await markPublished(creds, video, video.ig_media_id);
      return "published";
    }
    if (status.code === "ERROR" || status.code === "EXPIRED") {
      await backToReady(video, `Instagram could not process the video: ${status.detail || status.code}`);
      return "failed";
    }
    if (status.code === "FINISHED") {
      try {
        const mediaId = await publishContainer(creds, video.ig_container_id!);
        await markPublished(creds, video, mediaId);
        return "published";
      } catch (err) {
        if (err instanceof IgApiError && err.code === 9007 && Date.now() + 20_000 < deadline) {
          await sleep(10_000); // "media not ready yet" right after FINISHED
          continue;
        }
        // Ambiguous: it may have been published anyway. Re-check the container on the next run.
        const stop = await accountLevelError(err);
        await keepInFlight(video, `Publish call failed: ${errorMessage(err)}`, stop ? 60 : 5, !stop);
        return "failed";
      }
    }
    const age = video.container_created_at ? Date.now() - new Date(video.container_created_at).getTime() : 0;
    if (age > 60 * 60_000) {
      await backToReady(video, "Instagram took more than an hour to process the video.");
      return "failed";
    }
    if (Date.now() + 12_000 > deadline) {
      await release(video.id, runId);
      return "pending";
    }
    await sleep(10_000);
  }
}

export type PublishSummary = { published: number; pending: number; failed: number; skippedReason?: string };

export async function publishDue(opts: { budgetMs: number; maxNew?: number }): Promise<PublishSummary> {
  const deadline = Date.now() + opts.budgetMs;
  const runId = randomUUID();
  const summary: PublishSummary = { published: 0, pending: 0, failed: 0 };
  const settings = await getSettings();
  if (settings.paused) return { ...summary, skippedReason: "paused" };
  if (!settings.rightsConfirmed) return { ...summary, skippedReason: "content-rights confirmation missing (Settings)" };

  let creds: Creds;
  try {
    creds = await getCredentials();
  } catch {
    return { ...summary, skippedReason: "no Instagram account connected" };
  }
  if (creds.account.status === "needs_reconnect") return { ...summary, skippedReason: "Instagram needs reconnecting" };

  const sql = await db();
  const tally = (r: DriveResult) => summary[r]++;

  // 1) Resume containers created by earlier runs.
  const inflight = await sql<{ id: number }[]>`
    select id from videos
    where status = 'publishing' and ig_container_id is not null and (next_attempt_at is null or next_attempt_at <= now())
    order by container_created_at
  `;
  for (const { id } of inflight) {
    if (Date.now() + 15_000 > deadline) break;
    const video = await claim(id, "publishing", runId);
    if (video) tally(await driveContainer(creds, video, deadline, runId));
  }
  // Claimed but the container was never recorded (crashed mid-request): no container exists, safe to retry.
  await sql`
    update videos set status = 'ready', locked_at = null, locked_by = null
    where status = 'publishing' and ig_container_id is null and locked_at < now() - interval '15 minutes'
  `;

  // 2) Start new ones that are due.
  const maxNew = opts.maxNew ?? 2;
  for (let started = 0; started < maxNew && Date.now() + 60_000 < deadline; started++) {
    const due = await sql<VideoRow[]>`
      select * from videos
      where status = 'ready' and media_url is not null and scheduled_for <= now() + interval '2 minutes'
        and (next_attempt_at is null or next_attempt_at <= now())
      order by manual_time desc, scheduled_for asc
      limit 1
    `;
    const candidate = due[0];
    if (!candidate) break;

    if (!candidate.manual_time) {
      if ((await postsToday(settings)) >= settings.dailyLimit) {
        summary.skippedReason = "daily limit reached";
        break;
      }
      const [{ last }] = await sql<{ last: Date | null }[]>`select max(published_at) as last from videos where status = 'published'`;
      if (last && Date.now() - new Date(last).getTime() < settings.minGapMinutes * 60_000 * 0.9) {
        summary.skippedReason = "minimum gap since the last post not reached";
        break;
      }
    }
    const quota = await publishingQuota(creds);
    if (quota && quota.used >= quota.total) {
      summary.skippedReason = `Instagram API quota used (${quota.used}/${quota.total} in 24h)`;
      break;
    }

    const video = await claim(candidate.id, "ready", runId);
    if (!video) continue;

    let containerId: string;
    try {
      containerId = await createReelContainer(creds, {
        videoUrl: video.media_url!,
        caption: video.caption ?? "",
        shareToFeed: settings.shareToFeed,
        thumbOffsetMs: settings.thumbOffsetMs,
      });
    } catch (err) {
      summary.failed++;
      const stop = await accountLevelError(err);
      const permanent = err instanceof IgApiError && [2207026, 2207004, 2207005].includes(err.subcode ?? -1);
      await backToReady(video, errorMessage(err), { permanent, retryInMin: stop ? 60 : 30, countAttempt: !stop });
      if (stop) break;
      continue;
    }
    const rows = await sql<VideoRow[]>`
      update videos set ig_container_id = ${containerId}, container_created_at = now(), updated_at = now()
      where id = ${video.id} returning *
    `;
    await logEvent("info", "publish", `Instagram is processing #${video.id} (container ${containerId})`, { videoId: video.id });
    tally(await driveContainer(creds, rows[0], deadline, runId));
  }
  return summary;
}
