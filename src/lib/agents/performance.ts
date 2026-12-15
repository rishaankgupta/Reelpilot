import { getSettings } from "../settings";
import { localHour } from "../time";
import { fmt, median, narrate, pct, reelStats, saveReport } from "./common";

function bucketDuration(s: number | null) {
  if (s === null) return "unknown";
  if (s < 15) return "<15s";
  if (s < 30) return "15-30s";
  if (s < 60) return "30-60s";
  return "60s+";
}

export async function runPerformanceAgent() {
  const settings = await getSettings();
  // Reels need ~2 days for numbers to settle; skip the very latest ones for comparisons.
  const all = await reelStats(60);
  const settled = all.filter((r) => Date.now() - new Date(r.posted_at).getTime() > 36 * 3600 * 1000);
  const base = settled.length >= 3 ? settled : all;
  const med = median(base.map((r) => r.views));

  const rows = base.map((r) => {
    const reach = r.reach ?? r.views;
    const inter = r.total_interactions ?? (r.likes ?? 0) + (r.comments ?? 0) + (r.shares ?? 0) + (r.saved ?? 0);
    return {
      title: (r.title ?? r.caption ?? "").split("\n")[0].slice(0, 80),
      views: r.views,
      vs_median: med ? Number((r.views / med).toFixed(2)) : null,
      engagement_rate: reach ? Number((inter / reach).toFixed(4)) : null,
      shares_saves_per_1k_views: r.views ? Number((((r.shares ?? 0) + (r.saved ?? 0)) / (r.views / 1000)).toFixed(2)) : null,
      avg_watch_s: r.avg_watch_time_ms ? Number((r.avg_watch_time_ms / 1000).toFixed(1)) : null,
      duration_s: r.duration_s ? Math.round(r.duration_s) : null,
      posted_hour_local: localHour(new Date(r.posted_at), settings.timezone),
      caption_chars: (r.caption ?? "").length,
      permalink: r.permalink,
    };
  });
  const byViews = [...rows].sort((a, b) => b.views - a.views);
  const top = byViews.slice(0, 5);
  const bottom = byViews.slice(-5).reverse();

  const groups: Record<string, number[]> = {};
  base.forEach((r) => {
    const key = bucketDuration(r.duration_s);
    (groups[key] ??= []).push(r.views);
  });
  const durationMedians = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, { posts: v.length, median_views: median(v) }]));
  const avgEng = rows.filter((r) => r.engagement_rate !== null);
  const engMean = avgEng.length ? avgEng.reduce((a, r) => a + (r.engagement_rate ?? 0), 0) / avgEng.length : null;

  const metrics = {
    reels_analyzed: base.length,
    median_views: med || null,
    best_views: top[0]?.views ?? null,
    avg_engagement_rate: engMean !== null ? pct(engMean) : null,
  };
  const fallback = {
    headline: base.length
      ? `Median ${fmt(med)} views across ${base.length} reels; best: ${fmt(top[0]?.views)}`
      : "No reel metrics yet — they appear ~24-48h after the first posts",
    summary: base.length
      ? `Your top reel got ${top[0]?.vs_median ?? "?"}x the median views. Average engagement rate: ${metrics.avg_engagement_rate ?? "—"}.`
      : "Once a few reels are live, this agent compares them and finds patterns.",
    insights: top.slice(0, 3).map((t) => `Top: "${t.title}" — ${fmt(t.views)} views (${t.vs_median ?? "?"}x median)`),
    actions: base.length ? ["Queue more Shorts similar to your top performers (topic, length, hook)."] : ["Publish a few reels first."],
    metrics,
    data: { top, bottom, durationMedians },
  };
  const { report, model } = await narrate(
    "Performance analyst",
    { metrics, top_reels: top, weakest_reels: bottom, views_by_duration: durationMedians },
    fallback,
  );
  await saveReport("performance", report, model);
  return report;
}
