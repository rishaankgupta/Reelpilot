import { db } from "../db";
import { chatJson } from "../llm";
import { logEvent } from "../log";
import { fmt, median, reelStats, saveReport, type AgentReport } from "./common";

type Candidate = {
  id: number;
  title: string | null;
  source_views: number | null;
  duration_s: number | null;
  origin: string;
  channel_name: string | null;
  priority: number;
};

/**
 * Decides which queued channel Shorts go next. Pasted links (priority >= 1000) always stay first,
 * because you chose them explicitly; the agent only re-orders channel Shorts (priority 500-599).
 */
export async function runStrategyAgent() {
  const sql = await db();
  const candidates = await sql<Candidate[]>`
    select id, title, source_views::float8 as source_views, duration_s, origin, channel_name, priority
    from videos where status = 'queued' and origin = 'channel'
    order by priority desc limit 40
  `;
  const reels = await reelStats(60);
  const med = median(reels.map((r) => r.views));
  const winners = [...reels].sort((a, b) => b.views - a.views).slice(0, 6).map((r) => ({
    title: (r.title ?? r.caption ?? "").split("\n")[0].slice(0, 90),
    views: r.views,
    vs_median: med ? Number((r.views / med).toFixed(2)) : null,
  }));
  const losers = [...reels].sort((a, b) => a.views - b.views).slice(0, 4).map((r) => ({
    title: (r.title ?? r.caption ?? "").split("\n")[0].slice(0, 90),
    views: r.views,
  }));

  let ranking: { id: number; reason: string }[] = [];
  let report: AgentReport;
  let model: string | null = null;

  const deterministic = [...candidates]
    .sort((a, b) => (b.source_views ?? 0) - (a.source_views ?? 0))
    .slice(0, 10)
    .map((c) => ({ id: c.id, reason: `${fmt(c.source_views)} views on YouTube` }));

  if (candidates.length) {
    try {
      const system = [
        "You are the content strategist of an Instagram Reels autopilot that cross-posts a creator's own YouTube Shorts.",
        "Pick the 10 queued Shorts most likely to perform well on Instagram next, using: what already worked on this",
        "Instagram account (winners vs. weakest), YouTube view counts as a quality signal, and variety (avoid 3 near-identical topics in a row).",
        "Only use ids from the candidate list.",
        'Return JSON: {"ranking": [{"id": number, "reason": string (max 15 words)}], "headline": string,',
        '"summary": string, "insights": string[], "actions": string[]}',
      ].join(" ");
      const { data, provider, model: m } = await chatJson<{
        ranking?: { id: number; reason?: string }[];
        headline?: string;
        summary?: string;
        insights?: string[];
        actions?: string[];
      }>(
        system,
        JSON.stringify({
          instagram_winners: winners,
          instagram_weakest: losers,
          candidates: candidates.map((c) => ({
            id: c.id,
            title: (c.title ?? "").slice(0, 100),
            youtube_views: c.source_views,
            duration_s: c.duration_s,
          })),
        }),
        { temperature: 0.3 },
      );
      const valid = new Set(candidates.map((c) => c.id));
      ranking = (data.ranking ?? [])
        .filter((r) => valid.has(Number(r.id)))
        .map((r) => ({ id: Number(r.id), reason: String(r.reason ?? "").slice(0, 140) }))
        .filter((r, i, arr) => arr.findIndex((x) => x.id === r.id) === i)
        .slice(0, 10);
      model = `${provider}:${m}`;
      report = {
        headline: String(data.headline ?? `Next up: ${ranking.length} Shorts re-ranked`).slice(0, 140),
        summary: String(data.summary ?? "").slice(0, 1200),
        insights: (data.insights ?? []).map(String).slice(0, 6),
        actions: (data.actions ?? []).map(String).slice(0, 5),
        data: { ranking },
        ai: true,
      };
    } catch {
      ranking = [];
      report = undefined as unknown as AgentReport;
    }
    if (!ranking.length) {
      ranking = deterministic;
      model = null;
      report = {
        headline: `Next up: ${ranking.length} Shorts ordered by YouTube views`,
        summary: "AI was unavailable, so the queue is ordered by YouTube view counts (a decent proxy for quality).",
        insights: winners.slice(0, 3).map((w) => `Winner so far: "${w.title}" — ${fmt(w.views)} views`),
        actions: ["Add a free AI key (Gemini or Groq) for smarter picks."],
        data: { ranking },
        ai: false,
      };
    }
    // Undo yesterday's boosts so only today's picks sit in the 590-599 band.
    await sql`
      update videos set priority = 100 + 10 * log(coalesce(source_views, 0)::numeric + 1)::float8
      where status = 'queued' and origin = 'channel' and priority >= 500 and priority < 600
    `;
    // Apply: ranked channel Shorts get priority 599, 598, ... (below pasted links at 1000+).
    for (const [i, r] of ranking.entries()) {
      await sql`
        update videos set priority = ${599 - i},
          meta = meta || ${sql.json({ strategy_reason: r.reason, strategy_at: new Date().toISOString() })}
        where id = ${r.id} and status = 'queued'
      `;
    }
    await logEvent("info", "agents", `Strategist re-ranked ${ranking.length} queued Shorts`);
  } else {
    report = {
      headline: "Queue is empty — add a YouTube channel or paste links",
      summary: "The strategist ranks queued channel Shorts. Nothing to rank right now.",
      insights: winners.slice(0, 3).map((w) => `Winner so far: "${w.title}" — ${fmt(w.views)} views`),
      actions: ["Add a YouTube channel under Sources to keep the queue full."],
      data: { ranking: [] },
      ai: false,
    };
  }
  await saveReport("strategy", report, model);
  return report;
}
