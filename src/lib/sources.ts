import { db } from "./db";
import { errorMessage, logEvent } from "./log";
import { listChannelShorts, resolveChannel, type ShortInfo } from "./youtube";

export type SourceRow = {
  id: number;
  kind: string;
  input: string;
  channel_id: string;
  channel_title: string | null;
  channel_handle: string | null;
  enabled: boolean;
  backfill: boolean;
  sort: "views" | "newest";
  min_views: string | number;
  max_new_per_scan: number;
  last_scan_at: Date | null;
  last_scan_status: string | null;
  last_scan_found: number | null;
  backfilled_at: Date | null;
  created_at: Date;
};

export type ExtraLister = (channelId: string, handle: string | null, max: number) => Promise<ShortInfo[]>;

export async function listSources() {
  const sql = await db();
  return sql<(SourceRow & { queued: number; published: number })[]>`
    select s.*,
      (select count(*)::int from videos v where v.source_id = s.id and v.status in ('queued','scheduled','ready')) as queued,
      (select count(*)::int from videos v where v.source_id = s.id and v.status = 'published') as published
    from sources s order by s.created_at asc
  `;
}

export async function addSource(input: string, opts: { backfill: boolean; sort: "views" | "newest"; minViews: number; maxNewPerScan: number }) {
  const channel = await resolveChannel(input);
  const sql = await db();
  const rows = await sql<SourceRow[]>`
    insert into sources (kind, input, channel_id, channel_title, channel_handle, backfill, sort, min_views, max_new_per_scan)
    values ('youtube_channel', ${input.trim()}, ${channel.channelId}, ${channel.title}, ${channel.handle},
      ${opts.backfill}, ${opts.sort}, ${opts.minViews}, ${opts.maxNewPerScan})
    on conflict (kind, channel_id) do update set enabled = true, backfill = excluded.backfill, sort = excluded.sort,
      min_views = excluded.min_views, max_new_per_scan = excluded.max_new_per_scan
    returning *
  `;
  await logEvent("info", "sources", `Added YouTube channel ${channel.title ?? channel.channelId}`);
  return rows[0];
}

export async function updateSource(
  id: number,
  patch: Partial<{ enabled: boolean; backfill: boolean; sort: "views" | "newest"; min_views: number; max_new_per_scan: number }>,
) {
  const sql = await db();
  const cols = Object.keys(patch) as (keyof typeof patch)[];
  if (!cols.length) return;
  await sql`update sources set ${sql(patch, cols)} where id = ${id}`;
}

export async function deleteSource(id: number, removeQueued: boolean) {
  const sql = await db();
  if (removeQueued) await sql`delete from videos where source_id = ${id} and status in ('queued', 'skipped')`;
  await sql`delete from sources where id = ${id}`;
}

function score(s: ShortInfo): number {
  const views = Math.max(0, s.views ?? 0);
  const ageDays = s.publishedAt ? (Date.now() - new Date(s.publishedAt).getTime()) / 86_400_000 : 365;
  const recency = Math.max(0, 10 - ageDays / 30);
  return 100 + 10 * Math.log10(views + 1) + recency;
}

/** Fetches a channel's Shorts and queues the ones not seen before. */
export async function scanSource(source: SourceRow, extraLister?: ExtraLister) {
  const sql = await db();
  const firstScan = !source.last_scan_at;
  const wanted = source.backfill ? 200 : 50;
  let items: ShortInfo[] = [];
  let via = "";
  let backfilled = false;
  try {
    const res = await listChannelShorts(source.channel_id, wanted);
    items = res.items;
    via = res.via;
    if (!res.via.startsWith("rss")) backfilled = true; // the Data API already returns the full history
    // Without an API key the feed only has the latest 15. The worker backfills older Shorts once with yt-dlp.
    if (extraLister && source.backfill && !source.backfilled_at && res.via.startsWith("rss")) {
      try {
        const more = await extraLister(source.channel_id, source.channel_handle, wanted);
        const known = new Set(items.map((i) => i.videoId));
        for (const m of more) if (!known.has(m.videoId)) items.push(m);
        via += ` + yt-dlp backfill (${more.length})`;
        backfilled = true;
      } catch (err) {
        await logEvent("warn", "sources", `yt-dlp backfill listing failed: ${errorMessage(err)}`);
      }
    }
  } catch (err) {
    await sql`update sources set last_scan_at = now(), last_scan_status = ${`error: ${errorMessage(err)}`.slice(0, 300)} where id = ${source.id}`;
    throw err;
  }

  const minViews = Number(source.min_views ?? 0);
  const candidates = items
    .filter((s) => s.durationS === null || (s.durationS >= 3 && s.durationS <= 900))
    .filter((s) => s.views === null || s.views >= minViews);
  candidates.sort((a, b) =>
    source.sort === "newest"
      ? new Date(b.publishedAt ?? 0).getTime() - new Date(a.publishedAt ?? 0).getTime()
      : (b.views ?? -1) - (a.views ?? -1),
  );

  // Ignore already-known videos.
  const ids = candidates.map((c) => c.videoId);
  const existing = ids.length
    ? await sql<{ external_id: string }[]>`select external_id from videos where platform = 'youtube' and external_id in ${sql(ids)}`
    : [];
  const known = new Set(existing.map((e) => e.external_id));
  const fresh = candidates.filter((c) => !known.has(c.videoId));

  let queued = 0;
  let parked = 0;
  // "Only new uploads" mode: on the first scan, remember existing Shorts as skipped.
  const parkAsExisting = firstScan && !source.backfill;
  for (const s of fresh) {
    if (!parkAsExisting && queued >= source.max_new_per_scan) break; // the rest is picked up on a later scan
    const status = parkAsExisting ? "skipped" : "queued";
    await sql`
      insert into videos (source_id, origin, platform, external_id, source_url, title, description, channel_name,
        thumbnail_url, duration_s, source_views, source_likes, source_published_at, tags, priority, status, error)
      values (${source.id}, 'channel', 'youtube', ${s.videoId}, ${s.url}, ${s.title.slice(0, 300)},
        ${s.description.slice(0, 5000)}, ${s.channelTitle ?? source.channel_title}, ${s.thumbnail}, ${s.durationS},
        ${s.views}, ${s.likes}, ${s.publishedAt}, ${sql.json(s.tags.slice(0, 30))}, ${score(s)}, ${status},
        ${parkAsExisting ? "Existed before the channel was added (only-new mode). Click Retry to queue it." : null})
      on conflict (platform, external_id) do nothing
    `;
    if (status === "queued") queued++;
    else parked++;
  }
  // Refresh view counts of known Shorts so the strategy agent sees current numbers.
  for (const s of candidates.filter((c) => known.has(c.videoId) && c.views !== null)) {
    await sql`update videos set source_views = ${s.views} where platform = 'youtube' and external_id = ${s.videoId}`;
  }
  const status = `ok via ${via}: ${items.length} found, ${queued} queued${parked ? `, ${parked} existing skipped` : ""}`;
  await sql`
    update sources set last_scan_at = now(), last_scan_status = ${status}, last_scan_found = ${items.length},
      channel_title = coalesce(channel_title, ${items[0]?.channelTitle ?? null}),
      backfilled_at = case when ${backfilled} then coalesce(backfilled_at, now()) else backfilled_at end
    where id = ${source.id}
  `;
  await logEvent(queued ? "success" : "info", "sources", `${source.channel_title ?? source.channel_id}: ${status}`);
  return { found: items.length, queued, parked, via };
}

/** Scans enabled sources that were not scanned within `everyHours`. */
export async function scanDueSources(everyHours = 6, extraLister?: ExtraLister) {
  const sql = await db();
  const canBackfill = Boolean(extraLister);
  const due = await sql<SourceRow[]>`
    select * from sources
    where enabled and (
      last_scan_at is null
      or last_scan_at < now() - make_interval(hours => ${everyHours})
      or (${canBackfill} and backfill and backfilled_at is null)
    )
    order by last_scan_at nulls first
  `;
  const results = [];
  for (const s of due) {
    try {
      results.push({ id: s.id, ...(await scanSource(s, extraLister)) });
    } catch (err) {
      await logEvent("error", "sources", `Scan failed for ${s.channel_title ?? s.channel_id}: ${errorMessage(err)}`);
    }
  }
  return results;
}
