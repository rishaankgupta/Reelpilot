import Link from "next/link";
import { ActionButton } from "@/components/ActionButton";
import { AddLinksForm } from "@/components/AddLinksForm";
import { Badge, Card, Empty, PageHeader, Stat, Thumb } from "@/components/ui";
import { latestReports } from "@/lib/agents";
import { fmt } from "@/lib/agents/common";
import { followerDelta, lastTicks, recentEvents, views7d } from "@/lib/dashboard";
import { configSummary } from "@/lib/env";
import { getAccountPublic } from "@/lib/instagram";
import { listVideos, queueCounts } from "@/lib/queue";
import { getBestHours, pickSlots, postsToday } from "@/lib/scheduler";
import { getSettings } from "@/lib/settings";
import { formatLocal, isRecent, relative } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function Overview() {
  const [account, settings, counts, upcoming, published, events, ticks, reports, best, d7, v7] = await Promise.all([
    getAccountPublic(),
    getSettings(),
    queueCounts(),
    listVideos({ statuses: ["scheduled", "preparing", "ready", "publishing"], limit: 8 }),
    listVideos({ statuses: ["published"], limit: 5, order: "recent" }),
    recentEvents(10),
    lastTicks(),
    latestReports(),
    getBestHours(),
    followerDelta(7),
    views7d(),
  ]);
  const today = await postsToday(settings);
  const cfg = configSummary();
  const slots = pickSlots(settings, best.hours, settings.dailyLimit);
  const warnings: React.ReactNode[] = [];
  if (!account) warnings.push(<>No Instagram account connected yet — <Link className="underline" href="/settings">connect it in Settings</Link>.</>);
  if (account?.status === "needs_reconnect") warnings.push(<>Instagram rejected the token — <Link className="underline" href="/settings">reconnect</Link>.</>);
  if (!settings.rightsConfirmed) warnings.push(<>Publishing is paused until you confirm you own the content — <Link className="underline" href="/settings">Settings &gt; Posting</Link>.</>);
  if (settings.paused) warnings.push(<>Automation is paused (Settings &gt; Posting).</>);
  if (!cfg.blob) warnings.push(<>Vercel Blob is not connected, so videos cannot be handed to Instagram yet. See <Link className="underline" href="/setup">Setup check</Link>.</>);
  if (!ticks.worker) warnings.push(<>The GitHub worker has not run yet. Push the repo to GitHub and add the secrets (see <Link className="underline" href="/setup">Setup check</Link>).</>);
  else if (!isRecent(ticks.worker.at, 3 * 3600_000)) warnings.push(<>The worker last ran {relative(ticks.worker.at)}. Check GitHub &gt; Actions.</>);

  return (
    <div className="space-y-6">
      <PageHeader
        title={account ? `@${account.username}` : "Overview"}
        subtitle={account ? `${account.account_type ?? "Professional"} account · token ${account.token_expires_at ? `valid until ${formatLocal(account.token_expires_at, settings.timezone, "d LLL yyyy")}` : "valid"}` : "Paste links or add a YouTube channel, ReelPilot does the rest."}
        actions={
          <>
            <ActionButton endpoint="/api/jobs" body={{ job: "tick" }} label="Run now" busyLabel="Running…" />
            {cfg.githubDispatch ? <ActionButton endpoint="/api/jobs" body={{ job: "worker" }} label="Start worker" busyLabel="Starting…" /> : null}
          </>
        }
      />

      {warnings.length ? (
        <div className="space-y-2 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {warnings.map((w, i) => (
            <p key={i} className="flex gap-2"><b className="flex-none">!</b><span>{w}</span></p>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Followers" value={fmt(account?.followers_count ?? null)} sub={d7 !== null ? `${d7 >= 0 ? "+" : ""}${d7} in 7 days` : "trend after a few daily syncs"} />
        <Stat label="Views (7 days)" value={fmt(v7)} sub="account-level, from Instagram insights" />
        <Stat label="Posted today" value={`${today} / ${settings.dailyLimit}`} sub={`slots: ${slots.join(", ") || "none"} (${settings.timezone})`} />
        <Stat label="In queue" value={fmt((counts.queued ?? 0) + (counts.scheduled ?? 0) + (counts.ready ?? 0))} sub={`${counts.ready ?? 0} ready · ${counts.failed ?? 0} failed · ${counts.published ?? 0} published`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-5">
        <div className="min-w-0 space-y-6 xl:col-span-3">
          <Card title="Add Shorts / Reels links">
            <AddLinksForm />
            <p className="muted mt-3">
              YouTube Shorts, Instagram Reels, TikTok and most video links work. Only add videos you own or have permission to repost.
            </p>
          </Card>

          <Card title="Coming up" actions={<Link href="/queue" className="btn btn-sm">Open queue</Link>}>
            {upcoming.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {upcoming.map((v) => (
                  <li key={v.id} className="flex items-center gap-3 py-2.5">
                    <Thumb src={v.thumbnail_url} alt="" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{v.title ?? v.source_url}</div>
                      <div className="text-xs text-zinc-500">{formatLocal(v.scheduled_for, settings.timezone)} · {v.platform}</div>
                    </div>
                    <Badge status={v.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>Nothing scheduled. Add links above or a channel under Channels.</Empty>
            )}
          </Card>

          <Card title="Recently published">
            {published.length ? (
              <ul className="space-y-2">
                {published.map((v) => (
                  <li key={v.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate">{v.title ?? v.source_url}</span>
                    <span className="flex flex-none items-center gap-3 text-xs text-zinc-500">
                      {formatLocal(v.published_at, settings.timezone)}
                      {v.ig_permalink ? (
                        <a className="text-pink-600 underline" href={v.ig_permalink} target="_blank" rel="noreferrer">
                          view
                        </a>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No reels published yet.</Empty>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6 xl:col-span-2">
          <Card title="AI strategist says" actions={<Link href="/agents" className="btn btn-sm">All agents</Link>}>
            {reports.strategy ? (
              <div className="space-y-2">
                <p className="font-medium">{reports.strategy.report.headline}</p>
                <p className="muted">{reports.strategy.report.summary}</p>
                <p className="text-xs text-zinc-400">{relative(reports.strategy.created_at)} · {reports.strategy.model ?? "rules (no AI)"}</p>
              </div>
            ) : (
              <Empty>Agents run once a day, or press “Run agents” on the AI agents page.</Empty>
            )}
          </Card>

          <Card title="Health">
            <ul className="space-y-1.5 text-sm">
              <li>Worker (GitHub Actions / your PC): <b>{ticks.worker ? relative(ticks.worker.at) : "never ran"}</b></li>
              <li>Vercel cron: <b>{ticks.vercel ? relative(ticks.vercel.at) : "never ran"}</b></li>
              <li>Insights sync: <b>{ticks.insights ? relative(ticks.insights.at) : "never"}</b></li>
              <li>Best hours from: <b>{best.source}</b></li>
            </ul>
          </Card>

          <Card title="Activity">
            {events.length ? (
              <ul className="space-y-2">
                {events.map((e) => (
                  <li key={e.id} className="text-xs">
                    <span className="mr-2 text-zinc-400">{relative(e.at)}</span>
                    <Badge status={e.level}>{e.kind}</Badge> <span className="break-words">{e.message}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>No activity yet.</Empty>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
