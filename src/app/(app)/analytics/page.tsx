import { ActionButton } from "@/components/ActionButton";
import { HBar, HourBars, LineChart } from "@/components/charts";
import { Card, Empty, PageHeader, Stat } from "@/components/ui";
import { latestReports } from "@/lib/agents";
import { fmt } from "@/lib/agents/common";
import { followerSeries, lastTicks, recentPosts } from "@/lib/dashboard";
import { getBestHours, pickSlots } from "@/lib/scheduler";
import { getSettings } from "@/lib/settings";
import { formatLocal, relative } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function AnalyticsPage() {
  const [settings, series, posts, best, reports, ticks] = await Promise.all([
    getSettings(),
    followerSeries(90),
    recentPosts(40),
    getBestHours(),
    latestReports(),
    lastTicks(),
  ]);
  const reels = posts.filter((p) => (p.media_product_type ?? "").toUpperCase() === "REELS");
  const withViews = reels.filter((r) => r.views !== null);
  const maxViews = Math.max(0, ...withViews.map((r) => Number(r.views)));
  const totalViews = withViews.reduce((a, r) => a + Number(r.views), 0);
  const avgWatch = withViews.filter((r) => r.avg_watch_time_ms).map((r) => Number(r.avg_watch_time_ms) / 1000);
  const followers = series.filter((s) => s.followers_count !== null).map((s) => ({ label: s.taken_on.slice(5), value: Number(s.followers_count) }));
  const dailyViews = series.filter((s) => s.views !== null).map((s) => ({ label: s.taken_on.slice(5), value: Number(s.views) }));
  const timing = reports.timing?.report.data as { perHour?: { hour: string; score: number; posts: number }[] } | undefined;
  const hourScores = (timing?.perHour ?? []).map((p) => ({ hour: Number(p.hour.slice(0, 2)), score: p.score, posts: p.posts }));
  const slots = pickSlots(settings, best.hours, settings.dailyLimit).map((s) => Number(s.slice(0, 2)));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        subtitle={`Synced from Instagram ${ticks.insights ? relative(ticks.insights.at) : "never"} · Instagram can take up to 48h to finalize numbers.`}
        actions={<ActionButton endpoint="/api/jobs" body={{ job: "insights" }} label="Sync now" busyLabel="Syncing…" />}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Followers" value={fmt(followers.at(-1)?.value ?? null)} sub={followers.length > 1 ? `${followers.at(-1)!.value - followers[0].value >= 0 ? "+" : ""}${followers.at(-1)!.value - followers[0].value} over ${followers.length} days` : "—"} />
        <Stat label="Reels tracked" value={withViews.length} sub="last 90 days" />
        <Stat label="Reel views (sum)" value={fmt(totalViews)} sub={withViews.length ? `median ${fmt([...withViews].map((r) => Number(r.views)).sort((a, b) => a - b)[Math.floor(withViews.length / 2)])}` : "—"} />
        <Stat label="Avg watch time" value={avgWatch.length ? `${(avgWatch.reduce((a, b) => a + b, 0) / avgWatch.length).toFixed(1)}s` : "—"} sub="per view" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Followers">
          <LineChart points={followers} />
        </Card>
        <Card title="Daily account views">
          <LineChart points={dailyViews} color="#8134af" />
        </Card>
      </div>
      <Card title={`Best hours to post (${settings.timezone})`}>
        {hourScores.length ? <HourBars scores={hourScores} highlight={slots} /> : <Empty>The timing agent fills this in after its first run.</Empty>}
        <p className="muted mt-3">Highlighted: hours used for auto-scheduling ({best.source}).</p>
      </Card>
      <Card title="Reels">
        {reels.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-zinc-500">
                  <th className="py-2 pr-3">Reel</th>
                  <th className="py-2 pr-3">Posted</th>
                  <th className="w-48 py-2 pr-3">Views</th>
                  <th className="py-2 pr-3">Likes</th>
                  <th className="py-2 pr-3">Comments</th>
                  <th className="py-2 pr-3">Shares</th>
                  <th className="py-2 pr-3">Saves</th>
                  <th className="py-2">Avg watch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {reels.map((r) => (
                  <tr key={r.ig_media_id}>
                    <td className="max-w-64 py-2 pr-3">
                      <a href={r.permalink ?? "#"} target="_blank" rel="noreferrer" className="line-clamp-2 hover:underline">
                        {r.title ?? (r.caption ?? "").split("\n")[0] ?? r.ig_media_id}
                      </a>
                      {r.video_id ? <span className="text-[10px] text-pink-600">via ReelPilot</span> : null}
                    </td>
                    <td className="whitespace-nowrap py-2 pr-3 text-xs text-zinc-500">{formatLocal(r.posted_at, settings.timezone, "d LLL HH:mm")}</td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="w-14 text-right tabular-nums">{fmt(r.views === null ? null : Number(r.views))}</span>
                        <HBar value={Number(r.views ?? 0)} max={maxViews} />
                      </div>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{fmt(r.likes)}</td>
                    <td className="py-2 pr-3 tabular-nums">{fmt(r.comments)}</td>
                    <td className="py-2 pr-3 tabular-nums">{fmt(r.shares)}</td>
                    <td className="py-2 pr-3 tabular-nums">{fmt(r.saved)}</td>
                    <td className="py-2 tabular-nums">{r.avg_watch_time_ms ? `${(Number(r.avg_watch_time_ms) / 1000).toFixed(1)}s` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty>No reels synced yet. Connect Instagram and press “Sync now”.</Empty>
        )}
      </Card>
    </div>
  );
}
