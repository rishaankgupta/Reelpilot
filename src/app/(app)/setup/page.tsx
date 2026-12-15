import { headers } from "next/headers";
import Link from "next/link";
import { ActionButton } from "@/components/ActionButton";
import { TestAi } from "@/components/TestAi";
import { Card, Check, PageHeader } from "@/components/ui";
import { lastTicks } from "@/lib/dashboard";
import { configSummary } from "@/lib/env";
import { getAccountPublic, oauthConfigured } from "@/lib/instagram";
import { providerSummary } from "@/lib/llm";
import { getSettings } from "@/lib/settings";
import { isRecent, relative } from "@/lib/time";
import { baseFromHeaders } from "@/lib/urls";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const [cfg, account, settings, ticks] = await Promise.all([configSummary(), getAccountPublic(), getSettings(), lastTicks()]);
  const base = baseFromHeaders(await headers());
  const providers = providerSummary().filter((p) => p.id !== "pollinations");
  const workerFresh = isRecent(ticks.worker?.at, 3 * 3600_000);

  return (
    <div className="space-y-6">
      <PageHeader title="Setup check" subtitle="Everything ReelPilot needs, with what is still missing. The README has step-by-step screenshots-free instructions." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Required">
          <ul className="space-y-2.5">
            <Check ok={cfg.database}>Postgres database (<code>DATABASE_URL</code>) — free Neon via Vercel &gt; Storage</Check>
            <Check ok={cfg.appSecret}>
              <code>APP_SECRET</code> (32+ random chars) — the <b>same value</b> must be in GitHub Actions secrets
            </Check>
            <Check ok={cfg.dashboardPassword}>
              <code>DASHBOARD_PASSWORD</code> (10+ chars)
            </Check>
            <Check ok={cfg.blob}>
              Public Vercel Blob store (<code>BLOB_READ_WRITE_TOKEN</code>) — Instagram downloads the finished video from it
            </Check>
            <Check ok={Boolean(account && account.status === "ok")}>
              Instagram professional account connected {account ? `(@${account.username}, ${account.status})` : ""} — <Link className="underline" href="/settings">Settings</Link>
            </Check>
            <Check ok={settings.rightsConfirmed}>Content-rights confirmation ticked — <Link className="underline" href="/settings">Settings &gt; Posting</Link></Check>
            <Check ok={workerFresh}>
              GitHub Actions worker ran in the last 3 hours {ticks.worker ? `(last: ${relative(ticks.worker.at)})` : "(never)"}
            </Check>
            <Check ok={cfg.cronSecret}>
              <code>CRON_SECRET</code> (16+ chars) for the daily Vercel cron
            </Check>
          </ul>
          <div className="mt-4">
            <ActionButton endpoint="/api/jobs" body={{ job: "blob" }} label="Test Blob storage" busyLabel="Testing…" />
          </div>
        </Card>
        <Card title="Recommended (all free)">
          <ul className="space-y-2.5">
            <Check ok={providers.length > 0}>
              A free AI key: <code>GEMINI_API_KEY</code> or <code>GROQ_API_KEY</code> (also: OpenRouter, Cerebras, Mistral){providers.length ? ` — using ${providers.map((p) => p.id).join(", ")}` : ""}
            </Check>
            <Check ok={cfg.youtubeApiKey}>
              <code>YOUTUBE_API_KEY</code> — full Shorts history + view counts for channels
            </Check>
            <Check ok={settings.timezone !== "UTC"}>Time zone set ({settings.timezone})</Check>
            <Check ok={cfg.githubDispatch}>
              <code>GITHUB_DISPATCH_TOKEN</code> + <code>GITHUB_REPO</code> — “Post now” starts the worker instantly{cfg.githubRepo ? ` (repo: ${cfg.githubRepo})` : ""}
            </Check>
            <Check ok={oauthConfigured()}>
              <code>IG_APP_ID</code> + <code>IG_APP_SECRET</code> — one-click “Connect with Instagram” (pasting a token works without them)
            </Check>
          </ul>
          <div className="mt-4">
            <TestAi />
          </div>
        </Card>
      </div>
      <Card title="Values to copy">
        <dl className="grid gap-3 text-sm sm:grid-cols-[220px_1fr]">
          <dt className="font-semibold">Instagram OAuth redirect URI</dt>
          <dd>
            <code className="select-all break-all">{base}/api/instagram/callback</code>
          </dd>
          <dt className="font-semibold">Dashboard URL</dt>
          <dd>
            <code className="select-all">{base}</code>
          </dd>
          <dt className="font-semibold">Optional frequent trigger</dt>
          <dd>
            <code className="select-all break-all">{base}/api/cron/tick</code> with header <code>Authorization: Bearer $CRON_SECRET</code> (e.g. every 30 min from
            cron-job.org) for more punctual posting.
          </dd>
        </dl>
      </Card>
    </div>
  );
}
