import { db } from "../db";
import { chatJson } from "../llm";

export type AgentName = "growth" | "performance" | "timing" | "strategy";

export type AgentReport = {
  headline: string;
  summary: string;
  insights: string[];
  actions: string[];
  metrics?: Record<string, number | string | null>;
  data?: unknown;
  ai: boolean;
};

export type StoredReport = { id: number; agent: AgentName; created_at: Date; headline: string | null; report: AgentReport; model: string | null };

export const AGENT_INFO: Record<AgentName, { title: string; role: string }> = {
  growth: { title: "Growth tracker", role: "Tracks followers, reach and views over time and flags trends." },
  performance: { title: "Performance analyst", role: "Ranks your reels and finds what the winners have in common." },
  timing: { title: "Timing optimizer", role: "Learns the best hours to post from your own results." },
  strategy: { title: "Content strategist", role: "Picks which queued Shorts to post next and suggests next moves." },
};

export async function saveReport(agent: AgentName, report: AgentReport, model: string | null) {
  const sql = await db();
  await sql`
    insert into agent_reports (agent, headline, report, model)
    values (${agent}, ${report.headline.slice(0, 300)}, ${sql.json(report as never)}, ${model})
  `;
}

export async function latestReports(): Promise<Partial<Record<AgentName, StoredReport>>> {
  const sql = await db();
  const rows = await sql<StoredReport[]>`
    select distinct on (agent) id, agent, created_at, headline, report, model
    from agent_reports order by agent, created_at desc
  `;
  const out: Partial<Record<AgentName, StoredReport>> = {};
  for (const r of rows) out[r.agent] = r;
  return out;
}

export async function reportHistory(limit = 20) {
  const sql = await db();
  return sql<StoredReport[]>`
    select id, agent, created_at, headline, report, model from agent_reports order by created_at desc limit ${limit}
  `;
}

/**
 * Asks a free LLM to turn computed facts into a short, specific report.
 * Facts are computed in code first, so numbers are never invented by the model.
 */
export async function narrate(
  role: string,
  facts: Record<string, unknown>,
  fallback: Omit<AgentReport, "ai">,
): Promise<{ report: AgentReport; model: string | null }> {
  const system = [
    `You are the "${role}" agent of an Instagram Reels autopilot for a single creator.`,
    "You receive facts computed from real Instagram data. Use only these facts; never invent numbers.",
    "If data is thin (few posts, new account), say so and keep advice practical.",
    'Return JSON: {"headline": string (max 90 chars), "summary": string (2-3 sentences),',
    '"insights": string[] (3-5 specific observations with numbers), "actions": string[] (2-4 concrete next steps)}.',
  ].join(" ");
  try {
    const { data, provider, model } = await chatJson<Partial<AgentReport>>(system, JSON.stringify(facts).slice(0, 12_000), {
      temperature: 0.4,
    });
    const clean = (arr: unknown, max: number) =>
      (Array.isArray(arr) ? arr : []).map((x) => String(x).trim()).filter(Boolean).slice(0, max);
    const report: AgentReport = {
      headline: String(data.headline ?? fallback.headline).slice(0, 140),
      summary: String(data.summary ?? fallback.summary).slice(0, 1200),
      insights: clean(data.insights, 6).length ? clean(data.insights, 6) : fallback.insights,
      actions: clean(data.actions, 5).length ? clean(data.actions, 5) : fallback.actions,
      metrics: fallback.metrics,
      data: fallback.data,
      ai: true,
    };
    return { report, model: `${provider}:${model}` };
  } catch {
    return { report: { ...fallback, ai: false }, model: null };
  }
}

export type ReelStat = {
  ig_media_id: string;
  caption: string | null;
  posted_at: Date;
  views: number;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saved: number | null;
  total_interactions: number | null;
  avg_watch_time_ms: number | null;
  permalink: string | null;
  title: string | null;
  duration_s: number | null;
  video_id: number | null;
};

export async function reelStats(days = 60): Promise<ReelStat[]> {
  const sql = await db();
  const rows = await sql<ReelStat[]>`
    select p.ig_media_id, p.caption, p.posted_at, p.views::float8 as views, p.reach::float8 as reach, p.likes, p.comments,
      p.shares, p.saved, p.total_interactions, p.avg_watch_time_ms, p.permalink, v.title, v.duration_s, v.id as video_id
    from ig_posts p left join videos v on v.id = p.video_id
    where p.media_product_type = 'REELS' and p.views is not null and p.posted_at > now() - make_interval(days => ${days})
    order by p.posted_at desc
  `;
  return rows.map((r) => ({ ...r, views: Number(r.views), reach: r.reach === null ? null : Number(r.reach) }));
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function pct(n: number) {
  return `${(n * 100).toFixed(1)}%`;
}

export function fmt(n: number | null | undefined) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString("en-US");
}
