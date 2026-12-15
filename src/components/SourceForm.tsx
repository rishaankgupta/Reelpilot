"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client-api";

export function SourceForm() {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [backfill, setBackfill] = useState(true);
  const [sort, setSort] = useState<"views" | "newest">("views");
  const [minViews, setMinViews] = useState(0);
  const [maxNew, setMaxNew] = useState(25);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ source: { channel_title: string | null }; scan: { queued?: number; found?: number; via?: string; error?: string }; scheduled: number }>(
        "/api/sources",
        { body: { input, backfill, sort, minViews, maxNewPerScan: maxNew } },
      );
      setMsg(
        res.scan.error
          ? { ok: false, text: `Added ${res.source.channel_title ?? "channel"}, but the first scan failed: ${res.scan.error}` }
          : { ok: true, text: `Added ${res.source.channel_title ?? "channel"}: found ${res.scan.found} Shorts (${res.scan.via}), queued ${res.scan.queued}, scheduled ${res.scheduled}.` },
      );
      setInput("");
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <label className="label">YouTube channel</label>
        <input className="input" placeholder="@yourchannel  or  https://www.youtube.com/@yourchannel" value={input} onChange={(e) => setInput(e.target.value)} required />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="label">Which Shorts</label>
          <select className="input" value={backfill ? "all" : "new"} onChange={(e) => setBackfill(e.target.value === "all")}>
            <option value="all">Existing Shorts + new uploads</option>
            <option value="new">Only Shorts uploaded from now on</option>
          </select>
        </div>
        <div>
          <label className="label">Order</label>
          <select className="input" value={sort} onChange={(e) => setSort(e.target.value as "views" | "newest")}>
            <option value="views">Most viewed first</option>
            <option value="newest">Newest first</option>
          </select>
        </div>
        <div>
          <label className="label">Min. YouTube views</label>
          <input className="input" type="number" min={0} value={minViews} onChange={(e) => setMinViews(Number(e.target.value))} />
        </div>
        <div>
          <label className="label">Max new per scan (every 6h)</label>
          <input className="input" type="number" min={1} max={200} value={maxNew} onChange={(e) => setMaxNew(Number(e.target.value))} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={busy || input.trim().length < 2}>
          {busy ? "Adding & scanning…" : "Add channel"}
        </button>
        {msg ? <span className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</span> : null}
      </div>
    </form>
  );
}

export function SourceControls({ id, enabled }: { id: number; enabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function go(fn: () => Promise<unknown>, okText: (r: unknown) => string) {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg(okText(r));
      router.refresh();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap justify-end gap-1.5">
        <button
          className="btn btn-sm"
          disabled={busy}
          onClick={() =>
            go(
              () => api(`/api/sources/${id}`, { body: {} }),
              (r) => {
                const s = (r as { scan?: { found?: number; queued?: number } }).scan;
                return `Found ${s?.found ?? 0}, queued ${s?.queued ?? 0}`;
              },
            )
          }
        >
          Scan now
        </button>
        <button className="btn btn-sm" disabled={busy} onClick={() => go(() => api(`/api/sources/${id}`, { method: "PATCH", body: { enabled: !enabled } }), () => "Saved")}>
          {enabled ? "Pause" : "Resume"}
        </button>
        <button
          className="btn-danger btn-sm"
          disabled={busy}
          onClick={() => {
            if (!confirm("Remove this channel? Waiting Shorts from it will be removed from the queue too.")) return;
            go(() => api(`/api/sources/${id}?removeQueued=1`, { method: "DELETE" }), () => "Removed");
          }}
        >
          Remove
        </button>
      </div>
      {msg ? <span className="text-xs text-zinc-500">{msg}</span> : null}
    </div>
  );
}
