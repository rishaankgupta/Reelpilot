"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client-api";

type Item = {
  id: number;
  status: string;
  caption: string | null;
  caption_model: string | null;
  scheduled_for: string | null;
  manual_time: boolean;
};

export function QueueItemControls({ item }: { item: Item }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [caption, setCaption] = useState(item.caption ?? "");
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const locked = ["publishing", "preparing", "published"].includes(item.status);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setMsg(null);
    try {
      const res = (await fn()) as { worker?: string } | undefined;
      setMsg({ ok: true, text: res?.worker ?? "Saved" });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(null);
    }
  }

  const action = (a: string) => run(a, () => api(`/api/queue/${item.id}/action`, { body: { action: a } }));
  const tags = (caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {!locked && item.status !== "skipped" ? (
          <button className="btn btn-sm" disabled={!!busy} onClick={() => action("post-now")}>
            {busy === "post-now" ? "…" : "Post now"}
          </button>
        ) : null}
        {item.status === "queued" ? (
          <button className="btn btn-sm" disabled={!!busy} onClick={() => action("top")}>
            Move to top
          </button>
        ) : null}
        {["failed", "skipped"].includes(item.status) ? (
          <button className="btn btn-sm" disabled={!!busy} onClick={() => action(item.status === "failed" ? "retry" : "unskip")}>
            {item.status === "failed" ? "Retry" : "Queue again"}
          </button>
        ) : null}
        {!locked ? (
          <button className="btn btn-sm" disabled={!!busy} onClick={() => setEditing((e) => !e)}>
            {editing ? "Close" : "Edit caption / time"}
          </button>
        ) : null}
        {!locked && item.status !== "skipped" ? (
          <button className="btn btn-sm" disabled={!!busy} onClick={() => action("skip")}>
            Skip
          </button>
        ) : null}
        {!["publishing", "preparing"].includes(item.status) ? (
          <button
            className="btn-danger btn-sm"
            disabled={!!busy}
            onClick={() => confirm("Remove this item from ReelPilot? (Published reels stay on Instagram.)") && run("delete", () => api(`/api/queue/${item.id}`, { method: "DELETE" }))}
          >
            Delete
          </button>
        ) : null}
      </div>

      {editing ? (
        <div className="space-y-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <div>
            <label className="label">Caption ({caption.length}/2200 · {tags}/5 hashtags)</label>
            <textarea className="input min-h-28 text-sm" value={caption} maxLength={2200} onChange={(e) => setCaption(e.target.value)} placeholder="Leave empty to let the AI write it when the video is prepared." />
            <div className="mt-2 flex items-center gap-2">
              <button className="btn btn-sm" disabled={!!busy} onClick={() => run("caption", () => api(`/api/queue/${item.id}`, { method: "PATCH", body: { caption } }))}>
                Save caption
              </button>
              {tags > 5 ? <span className="text-xs text-red-600">Instagram allows max 5 hashtags.</span> : null}
            </div>
          </div>
          <div>
            <label className="label">Post at a specific time (your device&apos;s clock)</label>
            <div className="flex flex-wrap items-center gap-2">
              <input type="datetime-local" className="input max-w-60" value={when} onChange={(e) => setWhen(e.target.value)} />
              <button
                className="btn btn-sm"
                disabled={!when || !!busy}
                onClick={() => run("time", () => api(`/api/queue/${item.id}`, { method: "PATCH", body: { scheduledFor: new Date(when).toISOString() } }))}
              >
                Set time
              </button>
              {item.manual_time ? (
                <button className="btn btn-sm" disabled={!!busy} onClick={() => run("auto", () => api(`/api/queue/${item.id}`, { method: "PATCH", body: { scheduledFor: null } }))}>
                  Back to auto
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {msg ? <p className={`text-xs ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</p> : null}
    </div>
  );
}
