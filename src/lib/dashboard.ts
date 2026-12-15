import { db } from "./db";
import { getMeta } from "./meta";

/** Read-only queries used by the dashboard pages. */

export type EventRow = { id: number; at: Date; level: string; kind: string; message: string; video_id: number | null };

export async function recentEvents(limit = 15, levels?: string[]) {
  const sql = await db();
  return sql<EventRow[]>`
    select id, at, level, kind, message, video_id from events
    where ${levels?.length ? sql`level in ${sql(levels)}` : sql`true`}
    order by at desc limit ${limit}
  `;
}

export async function followerSeries(days = 60) {
  const sql = await db();
  return sql<{ taken_on: string; followers_count: number | null; views: number | null; reach: number | null }[]>`
    select taken_on::text as taken_on, followers_count, views::float8 as views, reach::float8 as reach
    from account_snapshots where taken_on > current_date - ${days}::int order by taken_on
  `;
}

export async function followerDelta(days: number): Promise<number | null> {
  const series = await followerSeries(days + 2);
  const withF = series.filter((s) => s.followers_count !== null);
  if (withF.length < 2) return null;
  return (withF.at(-1)!.followers_count ?? 0) - (withF[0].followers_count ?? 0);
}

export type PostRow = {
  ig_media_id: string;
  caption: string | null;
  permalink: string | null;
  thumbnail_url: string | null;
  posted_at: Date | null;
  media_product_type: string | null;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null;
  avg_watch_time_ms: number | null;
  video_id: number | null;
  title: string | null;
};

export async function recentPosts(limit = 30) {
  const sql = await db();
  const rows = await sql<PostRow[]>`
    select p.ig_media_id, p.caption, p.permalink, p.thumbnail_url, p.posted_at, p.media_product_type,
      p.views::float8 as views, p.reach::float8 as reach, p.likes, p.comments, p.shares, p.saved, p.avg_watch_time_ms,
      p.video_id, v.title
    from ig_posts p left join videos v on v.id = p.video_id
    order by p.posted_at desc nulls last limit ${limit}
  `;
  return rows;
}

export async function views7d(): Promise<number | null> {
  const sql = await db();
  const [{ s }] = await sql<{ s: number | null }[]>`
    select sum(views)::float8 as s from account_snapshots where taken_on > current_date - 7
  `;
  return s;
}

export type TickMeta = { at: string; summary: Record<string, unknown> } | null;

export async function lastTicks() {
  const [worker, vercel, dashboard, daily, insights] = await Promise.all([
    getMeta<TickMeta>("last_tick_worker", null),
    getMeta<TickMeta>("last_tick_vercel", null),
    getMeta<TickMeta>("last_tick_dashboard", null),
    getMeta<{ at: string } | null>("daily_last_run", null),
    getMeta<{ at: string } | null>("insights_last_sync", null),
  ]);
  return { worker, vercel, dashboard, daily, insights };
}
