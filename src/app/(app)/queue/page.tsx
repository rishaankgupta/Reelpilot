import Link from "next/link";
import { ActionButton } from "@/components/ActionButton";
import { AddLinksForm } from "@/components/AddLinksForm";
import { QueueItemControls } from "@/components/QueueItem";
import { Badge, Card, Empty, PageHeader, Thumb } from "@/components/ui";
import { UploadVideo } from "@/components/UploadVideo";
import { fmt } from "@/lib/agents/common";
import { blobConfigured } from "@/lib/storage";
import { listVideos, queueCounts, type VideoStatus } from "@/lib/queue";
import { getSettings } from "@/lib/settings";
import { formatLocal, relative } from "@/lib/time";

export const dynamic = "force-dynamic";

const TABS: { key: string; label: string; statuses: VideoStatus[] }[] = [
  { key: "upcoming", label: "Upcoming", statuses: ["scheduled", "preparing", "ready", "publishing"] },
  { key: "queued", label: "Waiting", statuses: ["queued"] },
  { key: "published", label: "Published", statuses: ["published"] },
  { key: "failed", label: "Failed", statuses: ["failed"] },
  { key: "skipped", label: "Skipped", statuses: ["skipped"] },
];

export default async function QueuePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const tab = TABS.find((t) => t.key === params.tab) ?? TABS[0];
  const [settings, counts, videos] = await Promise.all([
    getSettings(),
    queueCounts(),
    listVideos({ statuses: tab.statuses, limit: 200, order: tab.key === "published" ? "recent" : "schedule" }),
  ]);
  const count = (t: (typeof TABS)[number]) => t.statuses.reduce((a, s) => a + (counts[s] ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Queue"
        subtitle={`Times shown in ${settings.timezone}. Daily limit: ${settings.dailyLimit}. Waiting items are planned into free slots automatically.`}
        actions={<ActionButton endpoint="/api/jobs" body={{ job: "plan" }} label="Re-plan schedule" />}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Add links">
          <AddLinksForm />
        </Card>
        <Card title="Upload your own file">
          <UploadVideo enabled={blobConfigured()} />
          <p className="muted mt-2">Use this when a site blocks downloads. MP4/MOV up to 300 MB.</p>
        </Card>
      </div>

      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link key={t.key} href={`/queue?tab=${t.key}`} className={t.key === tab.key ? "btn-primary !py-1.5" : "btn !py-1.5"}>
            {t.label} <span className="opacity-70">{count(t)}</span>
          </Link>
        ))}
      </div>

      <Card>
        {videos.length ? (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {videos.map((v) => (
              <li key={v.id} className="flex flex-col gap-3 py-4 md:flex-row">
                <div className="flex min-w-0 flex-1 gap-3">
                  <Thumb src={v.thumbnail_url} alt="" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge status={v.status} />
                      <span className="text-xs text-zinc-500">
                        #{v.id} · {v.platform}
                        {v.origin === "channel" ? ` · ${v.channel_name ?? "channel"}` : v.origin === "upload" ? " · upload" : " · link"}
                        {v.source_views !== null ? ` · ${fmt(Number(v.source_views))} source views` : ""}
                        {v.duration_s ? ` · ${Math.round(v.duration_s)}s` : ""}
                      </span>
                    </div>
                    <a href={v.source_url} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium hover:underline">
                      {v.title ?? v.source_url}
                    </a>
                    <div className="text-xs text-zinc-500">
                      {v.status === "published"
                        ? `Published ${formatLocal(v.published_at, settings.timezone)}`
                        : v.scheduled_for
                          ? `${v.manual_time ? "Set by you" : "Auto slot"}: ${formatLocal(v.scheduled_for, settings.timezone)}`
                          : `Priority ${Math.round(v.priority)} · added ${relative(v.created_at)}`}
                      {v.ig_permalink ? (
                        <>
                          {" · "}
                          <a className="text-pink-600 underline" href={v.ig_permalink} target="_blank" rel="noreferrer">
                            open on Instagram
                          </a>
                        </>
                      ) : null}
                    </div>
                    {typeof v.meta?.strategy_reason === "string" ? (
                      <div className="text-xs text-violet-700 dark:text-violet-300"><b>AI pick:</b> {v.meta.strategy_reason}</div>
                    ) : null}
                    {v.caption ? (
                      <details className="text-xs">
                        <summary className="cursor-pointer text-zinc-500">Caption · {v.caption_model ?? "AI"}</summary>
                        <p className="mt-1 whitespace-pre-wrap rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950">{v.caption}</p>
                      </details>
                    ) : null}
                    {v.error ? <p className="text-xs text-red-600 dark:text-red-400"><b>Problem:</b> {v.error}</p> : null}
                  </div>
                </div>
                <div className="md:w-80 md:flex-none">
                  <QueueItemControls
                    item={{
                      id: v.id,
                      status: v.status,
                      caption: v.caption,
                      caption_model: v.caption_model,
                      scheduled_for: v.scheduled_for ? new Date(v.scheduled_for).toISOString() : null,
                      manual_time: v.manual_time,
                    }}
                  />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>Nothing here.</Empty>
        )}
      </Card>
    </div>
  );
}
