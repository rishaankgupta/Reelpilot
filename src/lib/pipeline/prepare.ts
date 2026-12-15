import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { generateCaption } from "../captions";
import { db } from "../db";
import { errorMessage, logEvent } from "../log";
import { brandVideo } from "../media/brand";
import { DownloadError, downloadHttp, downloadWithYtDlp, type SourceInfo } from "../media/download";
import type { VideoRow } from "../queue";
import { getSettings } from "../settings";
import { blobConfigured, uploadPublic } from "../storage";

/**
 * Worker-only (needs ffmpeg + yt-dlp): download -> brand -> park in public Blob -> AI caption.
 * Runs ahead of time for everything scheduled within `prepareHorizonHours`.
 */

const MAX_ATTEMPTS = 3;

function slug(s: string) {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "reel"
  );
}

async function prepareOne(video: VideoRow) {
  const sql = await db();
  const settings = await getSettings();
  const workDir = await mkdtemp(path.join(os.tmpdir(), `reelpilot-${video.id}-`));
  try {
    let source: string;
    let info: SourceInfo = {};
    if (video.origin === "upload") {
      source = await downloadHttp(video.upload_blob_url ?? video.source_url, workDir);
    } else {
      const res = await downloadWithYtDlp(video.source_url, workDir);
      source = res.file;
      info = res.info;
    }

    // Fill in metadata we did not have when the link was queued.
    const title = video.title || (info.title && !/^video by /i.test(info.title) ? info.title : null) || info.description?.split("\n")[0]?.slice(0, 120) || null;
    await sql`
      update videos set
        title = coalesce(${title}, title),
        description = coalesce(description, ${info.description?.slice(0, 5000) ?? null}),
        channel_name = coalesce(channel_name, ${info.channel ?? info.uploader ?? null}),
        thumbnail_url = coalesce(thumbnail_url, ${info.thumbnail ?? null}),
        source_views = coalesce(${info.view_count ?? null}, source_views),
        source_likes = coalesce(${info.like_count ?? null}, source_likes),
        tags = case when jsonb_array_length(tags) = 0 then ${sql.json((info.tags ?? []).slice(0, 30))} else tags end,
        updated_at = now()
      where id = ${video.id}
    `;

    const output = path.join(workDir, "reel.mp4");
    const branded = await brandVideo(source, output, workDir, {
      overlayPngDataUrl: settings.branding.overlayPng,
      fit: settings.branding.fit,
      loudnorm: settings.branding.loudnorm,
      brandingEnabled: settings.branding.enabled,
    });

    const body = await readFile(output);
    const uploaded = await uploadPublic(`reels/${video.id}-${slug(title ?? video.external_id)}.mp4`, body, "video/mp4", body.length);

    let caption = video.caption;
    let captionModel = video.caption_model;
    if (!video.caption_locked || !caption) {
      const res = await generateCaption(
        {
          title,
          description: video.description ?? info.description ?? null,
          tags: (video.tags?.length ? video.tags : info.tags) ?? [],
          channelName: video.channel_name ?? info.channel ?? info.uploader ?? null,
          platform: video.platform,
          durationS: branded.durationS,
        },
        settings.captions,
      );
      caption = res.caption;
      captionModel = res.model;
    }

    await sql`
      update videos set status = 'ready', media_url = ${uploaded.url}, media_bytes = ${branded.bytes},
        duration_s = ${branded.durationS}, caption = ${caption}, caption_model = ${captionModel},
        locked_at = null, locked_by = null, error = null, next_attempt_at = null,
        meta = meta || ${sql.json({ processed: { seconds: branded.seconds, fps: branded.fps, source: branded.source } })},
        updated_at = now()
      where id = ${video.id}
    `;
    await logEvent("success", "prepare", `Prepared #${video.id} "${(title ?? "").slice(0, 60)}" (${(branded.bytes / 1e6).toFixed(1)} MB, ${branded.seconds}s encode)`, {
      videoId: video.id,
    });
    return true;
  } catch (err) {
    const attempts = video.attempts + 1;
    const permanent = err instanceof DownloadError && err.permanent;
    const giveUp = permanent || attempts >= MAX_ATTEMPTS;
    const blocked = err instanceof DownloadError && err.blocked;
    const retryMin = blocked ? 120 : 30;
    await sql`
      update videos set status = ${giveUp ? "failed" : "scheduled"}, attempts = ${attempts},
        next_attempt_at = ${giveUp ? null : new Date(Date.now() + retryMin * 60_000)},
        locked_at = null, locked_by = null, error = ${errorMessage(err).slice(0, 1000)}, updated_at = now()
      where id = ${video.id}
    `;
    await logEvent(giveUp ? "error" : "warn", "prepare", `#${video.id}: ${errorMessage(err)}`, { videoId: video.id });
    return false;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function prepareDue(opts: { maxItems?: number; budgetMs: number }) {
  const deadline = Date.now() + opts.budgetMs;
  const settings = await getSettings();
  const summary = { prepared: 0, failed: 0, skippedReason: undefined as string | undefined };
  if (settings.paused) return { ...summary, skippedReason: "paused" };
  if (!settings.rightsConfirmed) return { ...summary, skippedReason: "content-rights confirmation missing (Settings)" };
  if (!blobConfigured()) return { ...summary, skippedReason: "BLOB_READ_WRITE_TOKEN missing" };

  const sql = await db();
  // Recover items stuck in 'preparing' after a crashed run.
  await sql`update videos set status = 'scheduled', locked_at = null
    where status = 'preparing' and locked_at < now() - interval '45 minutes'`;

  const host = os.hostname().slice(0, 60);
  const max = opts.maxItems ?? 4;
  for (let i = 0; i < max && Date.now() + 5 * 60_000 < deadline; i++) {
    const rows = await sql<VideoRow[]>`
      update videos set status = 'preparing', locked_at = now(), locked_by = ${host}, updated_at = now()
      where id = (
        select id from videos
        where status = 'scheduled'
          and scheduled_for <= now() + make_interval(hours => ${settings.prepareHorizonHours})
          and (next_attempt_at is null or next_attempt_at <= now())
        order by manual_time desc, scheduled_for asc
        limit 1
        for update skip locked
      )
      returning *
    `;
    const video = rows[0];
    if (!video) break;
    if (await prepareOne(video)) summary.prepared++;
    else summary.failed++;
  }
  return summary;
}
