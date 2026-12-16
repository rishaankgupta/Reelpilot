import { db } from "../db";
import { fmt, narrate, saveReport } from "./common";

type Snap = { taken_on: string; followers_count: number | null; reach: number | null; views: number | null };

export async function runGrowthAgent() {
  const sql = await db();
  const snaps = await sql<Snap[]>`
    select taken_on::text as taken_on, followers_count, reach::float8 as reach, views::float8 as views
    from account_snapshots where taken_on > current_date - 40 order by taken_on
  `;
  const [{ posts7, posts28 }] = await sql<{ posts7: number; posts28: number }[]>`
    select count(*) filter (where published_at > now() - interval '7 days')::int as posts7,
           count(*) filter (where published_at > now() - interval '28 days')::int as posts28
    from videos where status = 'published'
  `;
  const withFollowers = snaps.filter((s) => s.followers_count !== null);
  const latest = withFollowers.at(-1);
  const at = (daysAgo: number) => {
    if (!latest) return null;
    const target = new Date(new Date(latest.taken_on).getTime() - daysAgo * 86_400_000);
    let best: Snap | null = null;
    for (const s of withFollowers) if (new Date(s.taken_on) <= target) best = s;
    return best;
  };
  const d1 = at(1);
  const d7 = at(7);
  const d28 = at(28);
  const delta = (from: Snap | null) =>
    latest && from && latest.followers_count !== null && from.followers_count !== null ? latest.followers_count - from.followers_count : null;
  const sum = (arr: Snap[], key: "reach" | "views") => arr.reduce((a, s) => a + (s[key] ?? 0), 0);
  const last7 = snaps.slice(-7);
  const prev7 = snaps.slice(-14, -7);
  const views7 = sum(last7, "views");
  const viewsPrev7 = sum(prev7, "views");
  const reach7 = sum(last7, "reach");

  const metrics = {
    followers: latest?.followers_count ?? null,
    followers_change_1d: delta(d1),
    followers_change_7d: delta(d7),
    followers_change_28d: delta(d28),
    views_last_7d: views7 || null,
    views_prev_7d: viewsPrev7 || null,
    reach_last_7d: reach7 || null,
    reels_posted_7d: posts7,
    reels_posted_28d: posts28,
    days_of_data: snaps.length,
  };

  const g7 = metrics.followers_change_7d;
  const trend = views7 && viewsPrev7 ? (views7 - viewsPrev7) / viewsPrev7 : null;
  const fallback = {
    headline: latest
      ? `${fmt(latest.followers_count)} followers${g7 !== null ? ` (${g7 >= 0 ? "+" : ""}${g7} in 7 days)` : ""}`
      : "Not enough data yet — insights sync daily once Instagram is connected",
    summary: latest
      ? `You posted ${posts7} reel(s) in the last 7 days. Views in the last 7 days: ${fmt(views7)}${trend !== null ? ` (${trend >= 0 ? "+" : ""}${(trend * 100).toFixed(0)}% vs the previous week)` : ""}.`
      : "Connect Instagram and let the daily sync collect a few days of numbers.",
    insights: [
      `Followers change: 1d ${metrics.followers_change_1d ?? "—"}, 7d ${metrics.followers_change_7d ?? "—"}, 28d ${metrics.followers_change_28d ?? "—"}.`,
      `Reach last 7 days: ${fmt(reach7 || null)}; reels posted: ${posts7} (7d), ${posts28} (28d).`,
    ],
    actions: [posts7 < 5 ? "Post more consistently: aim for at least 1 reel per day." : "Keep the daily rhythm; consistency compounds."],
    metrics,
  };
  const { report, model } = await narrate("Growth tracker", { metrics, daily_snapshots: snaps.slice(-30) }, fallback);
  await saveReport("growth", report, model);
  return report;
}
