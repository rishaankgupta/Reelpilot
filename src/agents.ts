import { DateTime } from "luxon";
import { askJson } from "./ai/llm";
import type { Config } from "./config";
import { onlineFollowers, type Creds } from "./instagram";
import { errorMessage, log } from "./log";
import { DEFAULT_BEST_HOURS, slotTimes } from "./scheduler";
import type { AgentName, AgentReport, Db, PostMetrics } from "./store";
import { hhmm, localHour } from "./time";

/**
 * Four daily AI agents. Every number is computed here in code; the AI only explains the
 * facts and suggests next steps, so it cannot invent statistics.
 */

type Reel = PostMetrics & { views: number; postedAt: string };

function reels(db: Db, days: number, settledHours = 0): Reel[] {
  return Object.values(db.stats.posts).filter(
    (p): p is Reel =>
      (p.productType ?? "REELS").toUpperCase() === "REELS" &&
      typeof p.views === "number" &&
      Boolean(p.postedAt) &&
      Date.now() - new Date(p.postedAt!).getTime() < days * 86_400_000 &&
      Date.now() - new Date(p.postedAt!).getTime() > settledHours * 3_600_000,
  );
}

function median(xs: number[]) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function fmt(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString("en-US");
}

const titleOf = (db: Db, p: PostMetrics) => {
  const v = p.videoId ? db.videos.find((x) => x.id === p.videoId) : undefined;
  return (v?.title ?? p.caption ?? "").split("\n")[0].slice(0, 80);
};

async function narrate(role: string, facts: unknown, fallback: Omit<AgentReport, "ai" | "at">): Promise<AgentReport> {
  const system = [
    `You are the "${role}" agent of an Instagram Reels autopilot for one creator.`,
    "You get facts computed from real Instagram data. Use only these facts; never invent numbers.",
    "If there is little data (new account, few posts), say so and keep the advice practical.",
    'Return JSON: {"headline": string (max 90 chars), "summary": string (2-3 sentences), "insights": string[] (2-4 specific observations with numbers), "actions": string[] (1-3 concrete next steps)}.',
  ].join(" ");
  try {
    const { data, model } = await askJson<Partial<AgentReport>>(system, JSON.stringify(facts).slice(0, 8000), 0.4);
    const list = (x: unknown, n: number) => (Array.isArray(x) ? x.map((s) => String(s).trim()).filter(Boolean).slice(0, n) : []);
    return {
      headline: String(data.headline || fallback.headline).slice(0, 140),
      summary: String(data.summary || fallback.summary).slice(0, 900),
      insights: list(data.insights, 5).length ? list(data.insights, 5) : fallback.insights,
      actions: list(data.actions, 4).length ? list(data.actions, 4) : fallback.actions,
      data: fallback.data,
      ai: true,
      model,
      at: new Date().toISOString(),
    };
  } catch {
    return { ...fallback, ai: false, at: new Date().toISOString() };
  }
}

async function growth(db: Db): Promise<AgentReport> {
  const days = db.stats.days.filter((d) => typeof d.followers === "number");
  const last = days.at(-1);
  const back = (n: number) => {
    if (!last) return null;
    const target = DateTime.fromISO(last.day).minus({ days: n }).toISODate()!;
    const prev = [...days].reverse().find((d) => d.day <= target);
    return prev && last.followers !== undefined && prev.followers !== undefined ? last.followers - prev.followers : null;
  };
  const posted7 = db.videos.filter((v) => v.postedAt && Date.now() - new Date(v.postedAt).getTime() < 7 * 86_400_000).length;
  const views7 = db.stats.days.slice(-7).reduce((a, d) => a + (d.views ?? 0), 0);
  const viewsPrev7 = db.stats.days.slice(-14, -7).reduce((a, d) => a + (d.views ?? 0), 0);
  const facts = { followers: last?.followers ?? null, change_1d: back(1), change_7d: back(7), change_28d: back(28), views_last_7d: views7 || null, views_previous_7d: viewsPrev7 || null, reels_posted_last_7d: posted7, days_of_data: days.length };
  const g7 = facts.change_7d;
  return narrate("Growth tracker", facts, {
    headline: last ? `${fmt(last.followers)} followers${g7 !== null ? ` (${g7 >= 0 ? "+" : ""}${g7} this week)` : ""}` : "No numbers yet — they appear after the first daily sync",
    summary: last ? `${posted7} reel(s) posted in the last 7 days; account views in that time: ${fmt(views7 || null)}.` : "Instagram numbers are collected once a day.",
    insights: [`Followers change: 1 day ${facts.change_1d ?? "—"}, 7 days ${facts.change_7d ?? "—"}, 28 days ${facts.change_28d ?? "—"}.`],
    actions: posted7 < 5 ? ["Post consistently: at least one reel a day."] : ["Keep the daily rhythm."],
    data: facts,
  });
}

async function performance(db: Db, cfg: Config): Promise<AgentReport> {
  const all = reels(db, 60, 36);
  const base = all.length >= 3 ? all : reels(db, 60);
  const med = median(base.map((r) => r.views));
  const rows = base
    .map((r) => {
      const reach = r.reach ?? r.views;
      const inter = r.totalInteractions ?? (r.likes ?? 0) + (r.comments ?? 0) + (r.shares ?? 0) + (r.saved ?? 0);
      const v = r.videoId ? db.videos.find((x) => x.id === r.videoId) : undefined;
      return {
        title: titleOf(db, r),
        views: r.views,
        vs_median: med ? Number((r.views / med).toFixed(2)) : null,
        engagement_rate: reach ? Number((inter / reach).toFixed(4)) : null,
        avg_watch_s: r.avgWatchMs ? Number((r.avgWatchMs / 1000).toFixed(1)) : null,
        duration_s: v?.durationS ? Math.round(v.durationS) : null,
        posted_hour: localHour(r.postedAt, cfg.timezone),
      };
    })
    .sort((a, b) => b.views - a.views);
  const top = rows.slice(0, 5);
  return narrate("Performance analyst", { reels_analyzed: rows.length, median_views: med || null, top_reels: top, weakest_reels: rows.slice(-3) }, {
    headline: rows.length ? `Median ${fmt(med)} views over ${rows.length} reels; best ${fmt(top[0]?.views)}` : "No reel numbers yet (they arrive 1-2 days after posting)",
    summary: rows.length ? `Your best reel got ${top[0]?.vs_median ?? "?"}x the median views.` : "Once a few reels are live this agent compares them.",
    insights: top.slice(0, 3).map((t) => `"${t.title}" — ${fmt(t.views)} views`),
    actions: rows.length ? ["Post more Shorts like your best performers (topic, length, hook)."] : ["Post a few reels first."],
    data: { top, median: med },
  });
}

async function timing(db: Db, cfg: Config, creds: Creds | null): Promise<AgentReport> {
  const tz = cfg.timezone;
  const data = reels(db, 90, 36);
  const med = median(data.map((r) => r.views)) || 1;
  const prior = new Array<number>(24).fill(0.6);
  DEFAULT_BEST_HOURS.forEach((h, i) => (prior[h] = 1.2 - (i / DEFAULT_BEST_HOURS.length) * 0.5));
  const online = creds ? await onlineFollowers(creds) : null;
  if (online) {
    const max = Math.max(...online) || 1;
    for (let pacific = 0; pacific < 24; pacific++) {
      // Assumption: Instagram reports online_followers in US Pacific time.
      const local = DateTime.fromObject({ hour: pacific }, { zone: "America/Los_Angeles" }).setZone(tz).hour;
      prior[local] = 0.5 * prior[local] + 0.5 * (0.6 + 0.6 * (online[pacific] / max));
    }
  }
  const K = 2;
  const sums = new Array<number>(24).fill(0);
  const counts = new Array<number>(24).fill(0);
  for (const r of data) {
    const h = localHour(r.postedAt, tz);
    sums[h] += Math.min(r.views / med, 5);
    counts[h]++;
  }
  const scores = prior.map((p, h) => (sums[h] + K * p) / (counts[h] + K));
  const ranked = scores
    .map((s, h) => ({ h, s }))
    .filter(({ h }) => h >= 6 || counts[h] > 0)
    .sort((a, b) => b.s - a.s)
    .map(({ h }) => h);
  const source = data.length ? `your results (${data.length} reels)${online ? " + when your followers are online" : ""}` : online ? "when your followers are online" : "general Reels patterns (no data yet)";
  db.state.bestHours = { hours: ranked, source, at: new Date().toISOString() };
  const slots = slotTimes({ ...cfg, post_times: "auto" }, db);
  const report = await narrate(
    "Timing optimizer",
    { timezone: tz, chosen_times: slots, source, per_hour: scores.map((s, h) => ({ hour: hhmm(h), score: Number(s.toFixed(2)), posts: counts[h] })).filter((x) => x.posts > 0) },
    {
      headline: `Best times to post: ${slots.join(", ")} (${tz})`,
      summary: `Based on ${source}.${Array.isArray(cfg.post_times) ? " You set fixed times in reelpilot.yml, so these are only suggestions." : " Auto mode uses these times."}`,
      insights: [],
      actions: data.length < 10 ? ["Keep posting for 2 weeks so the timing can be learned from your own results."] : [],
      data: { slots },
    },
  );
  report.headline = `Best times to post: ${slots.join(", ")} (${tz})`;
  return report;
}

async function strategy(db: Db, cfg: Config): Promise<AgentReport> {
  const queued = db.videos.filter((v) => v.status === "queued" && v.origin === "channel").sort((a, b) => b.priority - a.priority).slice(0, 40);
  const winners = reels(db, 60)
    .sort((a, b) => b.views - a.views)
    .slice(0, 6)
    .map((r) => ({ title: titleOf(db, r), views: r.views }));
  const fallback: Omit<AgentReport, "ai" | "at"> = {
    headline: queued.length ? `${queued.length} channel Shorts waiting, best YouTube performers first` : "Queue is empty: open an issue with a link or add a channel",
    summary: queued.length ? "Ordered by YouTube views (a good signal of what people like)." : "Add youtube_channels in reelpilot.yml to keep the queue full.",
    insights: winners.slice(0, 3).map((w) => `Working well on Instagram: "${w.title}" (${fmt(w.views)} views)`),
    actions: [],
  };
  if (!queued.length || cfg.channel_order !== "most_viewed") return { ...fallback, ai: false, at: new Date().toISOString() };
  try {
    const system = [
      "You are the content strategist of an Instagram Reels autopilot that cross-posts a creator's own YouTube Shorts.",
      "Pick the 10 queued Shorts most likely to do well on Instagram next. Use what already worked on this Instagram account,",
      "YouTube view counts as a quality signal, and variety (avoid near-identical topics back to back). Only use ids from the list.",
      'Return JSON: {"ranking": [{"id": number, "reason": string (max 15 words)}], "headline": string, "summary": string, "insights": string[], "actions": string[]}.',
    ].join(" ");
    const { data, model } = await askJson<{ ranking?: { id: number; reason?: string }[]; headline?: string; summary?: string; insights?: string[]; actions?: string[] }>(
      system,
      JSON.stringify({ instagram_winners: winners, candidates: queued.map((v) => ({ id: v.id, title: (v.title ?? "").slice(0, 100), youtube_views: v.sourceViews ?? null })) }),
      0.3,
    );
    const valid = new Set(queued.map((v) => v.id));
    const ranking = (data.ranking ?? []).filter((r) => valid.has(Number(r.id))).filter((r, i, a) => a.findIndex((x) => Number(x.id) === Number(r.id)) === i).slice(0, 10);
    if (!ranking.length) throw new Error("empty ranking");
    for (const v of db.videos) if (v.origin === "channel" && v.status === "queued" && v.priority >= 500) v.priority = 100 + Math.min(99, 10 * Math.log10((v.sourceViews ?? 0) + 1));
    ranking.forEach((r, i) => {
      const v = db.videos.find((x) => x.id === Number(r.id))!;
      v.priority = 599 - i;
      v.strategyReason = String(r.reason ?? "").slice(0, 140);
    });
    return {
      headline: String(data.headline || `Next up: ${ranking.length} Shorts picked`).slice(0, 140),
      summary: String(data.summary || "").slice(0, 900),
      insights: (data.insights ?? []).map(String).slice(0, 5),
      actions: (data.actions ?? []).map(String).slice(0, 4),
      data: { ranking },
      ai: true,
      model,
      at: new Date().toISOString(),
    };
  } catch {
    return { ...fallback, ai: false, at: new Date().toISOString() };
  }
}

export async function runAgents(db: Db, cfg: Config, creds: Creds | null) {
  const jobs: [AgentName, () => Promise<AgentReport>][] = [
    ["timing", () => timing(db, cfg, creds)],
    ["growth", () => growth(db)],
    ["performance", () => performance(db, cfg)],
    ["strategy", () => strategy(db, cfg)],
  ];
  for (const [name, job] of jobs) {
    try {
      db.reports[name] = await job();
    } catch (err) {
      log("warn", `${name} agent failed: ${errorMessage(err)}`);
    }
  }
  log("info", "AI agents updated their reports.");
}
