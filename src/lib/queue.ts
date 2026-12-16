import { db } from "./db";
import { logEvent } from "./log";
import { deleteBlob } from "./storage";
import { identifyLink } from "./youtube";

export type VideoStatus =
  | "queued"
  | "scheduled"
  | "preparing"
  | "ready"
  | "publishing"
  | "published"
  | "failed"
  | "skipped";

export type VideoRow = {
  id: number;
  source_id: number | null;
  origin: "link" | "channel" | "upload";
  platform: string;
  external_id: string;
  source_url: string;
  title: string | null;
  description: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  duration_s: number | null;
  source_views: string | number | null;
  source_likes: string | number | null;
  source_published_at: Date | null;
  tags: string[];
  priority: number;
  status: VideoStatus;
  scheduled_for: Date | null;
  manual_time: boolean;
  attempts: number;
  next_attempt_at: Date | null;
  locked_at: Date | null;
  locked_by: string | null;
  media_url: string | null;
  media_bytes: string | number | null;
  upload_blob_url: string | null;
  caption: string | null;
  caption_model: string | null;
  caption_locked: boolean;
  ig_container_id: string | null;
  container_created_at: Date | null;
  ig_media_id: string | null;
  ig_permalink: string | null;
  published_at: Date | null;
  error: string | null;
  meta: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
};

export const ACTIVE_STATUSES: VideoStatus[] = ["scheduled", "preparing", "ready", "publishing"];

async function youtubeOembed(url: string): Promise<{ title?: string; thumbnail_url?: string; author_name?: string } | null> {
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
      signal: AbortSignal.timeout(6000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as { title?: string; thumbnail_url?: string; author_name?: string };
  } catch {
    return null;
  }
}

/** Adds pasted links to the queue. Links jump ahead of channel Shorts (higher priority). */
export async function addLinks(rawLinks: string[]) {
  const sql = await db();
  const links = [...new Set(rawLinks.map((l) => l.trim()).filter(Boolean))].slice(0, 100);
  const result = { added: [] as number[], duplicates: [] as string[], invalid: [] as string[] };
  const [{ max }] = await sql<{ max: number | null }[]>`select max(priority) as max from videos where origin = 'link'`;
  let priority = Math.max(1000, (max ?? 1000) + 1);
  for (const link of links) {
    let id;
    try {
      id = identifyLink(link);
    } catch {
      result.invalid.push(link);
      continue;
    }
    const meta = id.platform === "youtube" ? await youtubeOembed(id.url) : null;
    const rows = await sql<{ id: number }[]>`
      insert into videos (origin, platform, external_id, source_url, title, thumbnail_url, channel_name, priority)
      values ('link', ${id.platform}, ${id.externalId}, ${id.url}, ${meta?.title ?? null},
        ${meta?.thumbnail_url ?? null}, ${meta?.author_name ?? null}, ${priority})
      on conflict (platform, external_id) do nothing
      returning id
    `;
    if (rows.length) {
      result.added.push(rows[0].id);
      priority += 1;
    } else {
      result.duplicates.push(link);
    }
  }
  if (result.added.length) await logEvent("info", "queue", `Added ${result.added.length} link(s) to the queue`);
  return result;
}

/** Registers a file uploaded straight to Vercel Blob from the dashboard. */
export async function addUpload(blobUrl: string, pathname: string, title: string) {
  const sql = await db();
  const rows = await sql<{ id: number }[]>`
    insert into videos (origin, platform, external_id, source_url, upload_blob_url, title, priority)
    values ('upload', 'upload', ${pathname}, ${blobUrl}, ${blobUrl}, ${title.slice(0, 200)}, 1500)
    on conflict (platform, external_id) do nothing
    returning id
  `;
  if (rows.length) await logEvent("info", "queue", `Uploaded file "${title}" added to the queue`, { videoId: rows[0].id });
  return rows[0]?.id ?? null;
}

export async function listVideos(opts: { statuses?: VideoStatus[]; limit?: number; order?: "schedule" | "recent" } = {}) {
  const sql = await db();
  const limit = Math.min(opts.limit ?? 100, 500);
  const statuses = opts.statuses?.length ? opts.statuses : null;
  if (opts.order === "recent") {
    return sql<VideoRow[]>`
      select * from videos
      where ${statuses ? sql`status in ${sql(statuses)}` : sql`true`}
      order by coalesce(published_at, updated_at) desc
      limit ${limit}
    `;
  }
  return sql<VideoRow[]>`
    select * from videos
    where ${statuses ? sql`status in ${sql(statuses)}` : sql`true`}
    order by (scheduled_for is null), scheduled_for asc, priority desc, created_at asc
    limit ${limit}
  `;
}

export async function getVideo(id: number) {
  const sql = await db();
  const rows = await sql<VideoRow[]>`select * from videos where id = ${id}`;
  return rows[0] ?? null;
}

export async function queueCounts() {
  const sql = await db();
  const rows = await sql<{ status: VideoStatus; n: number }[]>`
    select status, count(*)::int as n from videos group by status
  `;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export async function updateCaption(id: number, caption: string) {
  const sql = await db();
  const clean = caption.slice(0, 2200);
  await sql`update videos set caption = ${clean}, caption_locked = true, caption_model = 'edited by you', updated_at = now() where id = ${id}`;
}

export async function setSchedule(id: number, when: Date | null) {
  const sql = await db();
  if (when) {
    await sql`
      update videos set scheduled_for = ${when}, manual_time = true,
        status = case when status in ('queued', 'failed') then 'scheduled' else status end,
        error = case when status = 'failed' then null else error end,
        updated_at = now()
      where id = ${id} and status not in ('published', 'publishing', 'preparing')
    `;
  } else {
    await sql`
      update videos set scheduled_for = null, manual_time = false,
        status = case when status = 'scheduled' then 'queued' else status end, updated_at = now()
      where id = ${id} and status in ('scheduled', 'ready', 'queued')
    `;
  }
}

export type VideoAction = "post-now" | "retry" | "skip" | "unskip" | "top";

export async function videoAction(id: number, action: VideoAction) {
  const sql = await db();
  const video = await getVideo(id);
  if (!video) throw new Error("Not found");
  switch (action) {
    case "post-now":
      if (["published", "publishing", "preparing"].includes(video.status)) throw new Error(`Cannot post now while ${video.status}.`);
      await sql`
        update videos set scheduled_for = now(), manual_time = true, attempts = 0, next_attempt_at = null, error = null,
          status = case when status = 'ready' then 'ready' else 'scheduled' end, updated_at = now()
        where id = ${id}
      `;
      break;
    case "retry":
      await sql`
        update videos set status = 'queued', attempts = 0, next_attempt_at = null, error = null,
          scheduled_for = null, manual_time = false, ig_container_id = null, updated_at = now()
        where id = ${id} and status in ('failed', 'skipped')
      `;
      break;
    case "skip":
      if (["published", "publishing", "preparing"].includes(video.status)) throw new Error(`Cannot skip while ${video.status}.`);
      await deleteBlob(video.media_url);
      await sql`
        update videos set status = 'skipped', scheduled_for = null, media_url = null, updated_at = now() where id = ${id}
      `;
      break;
    case "unskip":
      await sql`update videos set status = 'queued', error = null, updated_at = now() where id = ${id} and status = 'skipped'`;
      break;
    case "top": {
      const [{ max }] = await sql<{ max: number | null }[]>`select max(priority) as max from videos`;
      await sql`update videos set priority = ${(max ?? 0) + 1} , updated_at = now() where id = ${id}`;
      break;
    }
  }
  await logEvent("info", "queue", `Action "${action}" on #${id}`, { videoId: id });
}

export async function deleteVideo(id: number) {
  const sql = await db();
  const video = await getVideo(id);
  if (!video) return;
  if (["publishing", "preparing"].includes(video.status)) throw new Error(`Cannot delete while ${video.status}.`);
  await deleteBlob(video.media_url);
  if (video.origin === "upload") await deleteBlob(video.upload_blob_url);
  await sql`delete from videos where id = ${id}`;
}
