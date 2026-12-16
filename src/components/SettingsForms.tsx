"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client-api";

type Posting = {
  timezone: string;
  dailyLimit: number;
  slotMode: "auto" | "manual";
  manualSlots: string[];
  minGapMinutes: number;
  prepareHorizonHours: number;
  paused: boolean;
  rightsConfirmed: boolean;
  shareToFeed: boolean;
  thumbOffsetMs: number;
};

type Captions = {
  useAi: boolean;
  niche: string;
  tone: string;
  language: string;
  cta: string;
  fixedHashtags: string[];
  hashtagCount: number;
  emojis: boolean;
  creditLine: string;
  extraInstructions: string;
};

function useSaver() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(patch: unknown) {
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/settings", { method: "PUT", body: patch });
      setMsg({ ok: true, text: "Saved" });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }
  return { busy, msg, save };
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: React.ReactNode; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-1 h-4 w-4 accent-pink-600" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint ? <span className="block text-xs text-zinc-500">{hint}</span> : null}
      </span>
    </label>
  );
}

export function PostingForm({ initial, zones }: { initial: Posting; zones: string[] }) {
  const [s, setS] = useState(initial);
  const [slotsText, setSlotsText] = useState(initial.manualSlots.join(", "));
  const { busy, msg, save } = useSaver();
  const set = <K extends keyof Posting>(k: K, v: Posting[K]) => setS((p) => ({ ...p, [k]: v }));
  const deviceTz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        const manualSlots = slotsText
          .split(/[\s,]+/)
          .map((t) => t.trim())
          .filter(Boolean)
          .map((t) => (/^\d:\d\d$/.test(t) ? `0${t}` : t));
        save({ ...s, manualSlots });
      }}
    >
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
        <Toggle
          checked={s.rightsConfirmed}
          onChange={(v) => set("rightsConfirmed", v)}
          label="I own, or have permission to repost, every video I add to ReelPilot."
          hint="Required before anything is published. Reposting other people's videos can get your Instagram account restricted and is usually copyright infringement."
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Reels per day (daily limit)</label>
          <input className="input" type="number" min={0} max={25} value={s.dailyLimit} onChange={(e) => set("dailyLimit", Number(e.target.value))} />
          <p className="mt-1 text-xs text-zinc-500">0 = stop posting. Instagram&apos;s own API cap is far higher, but 1-4/day is healthier for reach.</p>
        </div>
        <div>
          <label className="label">Time zone</label>
          <div className="flex gap-2">
            <select className="input" value={s.timezone} onChange={(e) => set("timezone", e.target.value)}>
              {[...new Set([s.timezone, deviceTz, ...zones])].map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
            {deviceTz !== s.timezone ? (
              <button type="button" className="btn btn-sm whitespace-nowrap" onClick={() => set("timezone", deviceTz)}>
                Use {deviceTz}
              </button>
            ) : null}
          </div>
        </div>
        <div>
          <label className="label">Posting times</label>
          <select className="input" value={s.slotMode} onChange={(e) => set("slotMode", e.target.value as "auto" | "manual")}>
            <option value="auto">Auto — best hours learned by the timing agent</option>
            <option value="manual">Manual — my own times</option>
          </select>
        </div>
        <div>
          <label className="label">Manual times (HH:MM, comma separated)</label>
          <input className="input" value={slotsText} onChange={(e) => setSlotsText(e.target.value)} disabled={s.slotMode !== "manual"} placeholder="09:00, 13:00, 19:00" />
        </div>
        <div>
          <label className="label">Minimum gap between posts (minutes)</label>
          <input className="input" type="number" min={15} max={720} value={s.minGapMinutes} onChange={(e) => set("minGapMinutes", Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Prepare videos this many hours ahead</label>
          <input className="input" type="number" min={1} max={72} value={s.prepareHorizonHours} onChange={(e) => set("prepareHorizonHours", Number(e.target.value))} />
          <p className="mt-1 text-xs text-zinc-500">Use 36-48 if the worker runs on a computer that is not always on.</p>
        </div>
        <div>
          <label className="label">Cover frame (milliseconds into the video)</label>
          <input className="input" type="number" min={0} max={60000} step={100} value={s.thumbOffsetMs} onChange={(e) => set("thumbOffsetMs", Number(e.target.value))} />
        </div>
      </div>
      <div className="space-y-3">
        <Toggle checked={s.shareToFeed} onChange={(v) => set("shareToFeed", v)} label="Also show reels in the main feed grid" />
        <Toggle checked={s.paused} onChange={(v) => set("paused", v)} label="Pause all automation" hint="Nothing is prepared or published while paused." />
      </div>
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save posting settings"}
        </button>
        {msg ? <span className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</span> : null}
      </div>
    </form>
  );
}

export function CaptionForm({ initial }: { initial: Captions }) {
  const [c, setC] = useState(initial);
  const [tagsText, setTagsText] = useState(initial.fixedHashtags.map((t) => `#${t}`).join(" "));
  const { busy, msg, save } = useSaver();
  const set = <K extends keyof Captions>(k: K, v: Captions[K]) => setC((p) => ({ ...p, [k]: v }));
  const fixed = tagsText
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#+/, "").trim())
    .filter(Boolean);

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save({ captions: { ...c, fixedHashtags: fixed.slice(0, 5) } });
      }}
    >
      <Toggle checked={c.useAi} onChange={(v) => set("useAi", v)} label="Write captions with AI" hint="Off = simple template from the video's title, description and tags." />
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Your niche / topic</label>
          <input className="input" value={c.niche} onChange={(e) => set("niche", e.target.value)} placeholder="e.g. home workouts, street food in Mumbai" />
        </div>
        <div>
          <label className="label">Tone</label>
          <input className="input" value={c.tone} onChange={(e) => set("tone", e.target.value)} />
        </div>
        <div>
          <label className="label">Language</label>
          <input className="input" value={c.language} onChange={(e) => set("language", e.target.value)} placeholder="English, Hindi, Hinglish…" />
        </div>
        <div>
          <label className="label">Call to action</label>
          <input className="input" value={c.cta} onChange={(e) => set("cta", e.target.value)} />
        </div>
        <div>
          <label className="label">Always include hashtags (max 5)</label>
          <input className="input" value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="#yourbrand" />
          {fixed.length > 5 ? <p className="mt-1 text-xs text-red-600">Instagram allows 5 hashtags per post in total.</p> : null}
        </div>
        <div>
          <label className="label">Hashtags per caption (0-5)</label>
          <input className="input" type="number" min={0} max={5} value={c.hashtagCount} onChange={(e) => set("hashtagCount", Number(e.target.value))} />
        </div>
        <div className="sm:col-span-2">
          <label className="label">Credit / extra line (optional, {"{channel}"} = source channel name)</label>
          <input className="input" value={c.creditLine} onChange={(e) => set("creditLine", e.target.value)} placeholder="Full videos on YouTube: {channel}" />
        </div>
        <div className="sm:col-span-2">
          <label className="label">Extra instructions for the AI</label>
          <textarea className="input min-h-20" value={c.extraInstructions} onChange={(e) => set("extraInstructions", e.target.value)} placeholder="e.g. Always ask a question at the end. Never mention prices." />
        </div>
      </div>
      <Toggle checked={c.emojis} onChange={(v) => set("emojis", v)} label="Use emojis" />
      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save caption settings"}
        </button>
        {msg ? <span className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</span> : null}
      </div>
    </form>
  );
}
