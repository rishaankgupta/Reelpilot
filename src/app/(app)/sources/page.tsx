import { Badge, Card, Empty, PageHeader } from "@/components/ui";
import { SourceControls, SourceForm } from "@/components/SourceForm";
import { fmt } from "@/lib/agents/common";
import { env } from "@/lib/env";
import { listSources } from "@/lib/sources";
import { relative } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function SourcesPage() {
  const sources = await listSources();
  return (
    <div className="space-y-6">
      <PageHeader
        title="YouTube channels"
        subtitle="ReelPilot checks each channel every 6 hours, queues new Shorts and the AI strategist decides the order."
      />
      <Card title="Add a channel">
        <SourceForm />
        <p className="muted mt-3">
          {env.youtubeApiKey
            ? "Using the YouTube Data API (full Shorts history)."
            : "No YOUTUBE_API_KEY: the first scan on Vercel sees the latest 15 Shorts; the worker then backfills older ones with yt-dlp. A free API key gives the full history plus view/like counts."}
        </p>
      </Card>
      <Card title="Channels">
        {sources.length ? (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {sources.map((s) => (
              <li key={s.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a className="font-semibold hover:underline" href={`https://www.youtube.com/channel/${s.channel_id}/shorts`} target="_blank" rel="noreferrer">
                      {s.channel_title ?? s.channel_handle ?? s.channel_id}
                    </a>
                    <Badge status={s.enabled ? "ok" : "skipped"}>{s.enabled ? "active" : "paused"}</Badge>
                  </div>
                  <div className="mt-1 text-xs text-zinc-500">
                    {s.backfill ? "existing + new Shorts" : "only new Shorts"} · {s.sort === "views" ? "most viewed first" : "newest first"}
                    {Number(s.min_views) > 0 ? ` · min ${fmt(Number(s.min_views))} views` : ""} · {s.queued} waiting · {s.published} published
                  </div>
                  <div className="mt-1 text-xs text-zinc-500">
                    Last scan {relative(s.last_scan_at)}: {s.last_scan_status ?? "—"}
                  </div>
                </div>
                <SourceControls id={s.id} enabled={s.enabled} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No channels yet.</Empty>
        )}
      </Card>
    </div>
  );
}
