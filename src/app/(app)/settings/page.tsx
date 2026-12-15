import { headers } from "next/headers";
import { BrandingEditor, type EditorState } from "@/components/BrandingEditor";
import { InstagramConnect } from "@/components/InstagramConnect";
import { CaptionForm, PostingForm } from "@/components/SettingsForms";
import { Card, PageHeader } from "@/components/ui";
import { getAccountPublic, oauthConfigured } from "@/lib/instagram";
import { listVideos } from "@/lib/queue";
import { getSettings } from "@/lib/settings";
import { baseFromHeaders } from "@/lib/urls";

export const dynamic = "force-dynamic";

const ZONES = [
  "UTC",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Dhaka",
  "Asia/Jakarta",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Istanbul",
  "Africa/Lagos",
  "Africa/Cairo",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "America/Mexico_City",
];

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const [settings, account, recent] = await Promise.all([getSettings(), getAccountPublic(), listVideos({ limit: 1 })]);
  const base = baseFromHeaders(await headers());
  const igMsg = params.ig === "connected" ? "Instagram connected." : params.ig === "error" ? `Instagram login failed: ${params.message ?? ""}` : null;

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" />
      {igMsg ? (
        <div className={`rounded-xl p-3 text-sm ${params.ig === "connected" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" : "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300"}`}>
          {igMsg}
        </div>
      ) : null}
      <Card title="Instagram account">
        <InstagramConnect
          account={
            account
              ? {
                  ...account,
                  token_expires_at: account.token_expires_at ? new Date(account.token_expires_at).toISOString() : null,
                }
              : null
          }
          oauth={oauthConfigured()}
          redirectUri={`${base}/api/instagram/callback`}
        />
      </Card>
      <Card title="Posting">
        <PostingForm
          zones={ZONES}
          initial={{
            timezone: settings.timezone,
            dailyLimit: settings.dailyLimit,
            slotMode: settings.slotMode,
            manualSlots: settings.manualSlots,
            minGapMinutes: settings.minGapMinutes,
            prepareHorizonHours: settings.prepareHorizonHours,
            paused: settings.paused,
            rightsConfirmed: settings.rightsConfirmed,
            shareToFeed: settings.shareToFeed,
            thumbOffsetMs: settings.thumbOffsetMs,
          }}
        />
      </Card>
      <Card title="Branding (first-level editing)">
        <BrandingEditor
          initialEditor={settings.branding.editor as Partial<EditorState>}
          enabled={settings.branding.enabled}
          fit={settings.branding.fit}
          loudnorm={settings.branding.loudnorm}
          hasOverlay={Boolean(settings.branding.overlayPng)}
          sampleImage={recent[0]?.thumbnail_url ?? null}
        />
      </Card>
      <Card title="Captions & hashtags">
        <CaptionForm initial={settings.captions} />
      </Card>
    </div>
  );
}
