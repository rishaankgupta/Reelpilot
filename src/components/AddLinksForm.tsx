"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client-api";

export function AddLinksForm() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const links = text
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => /^https?:\/\//i.test(s));
    if (!links.length) {
      setMsg({ ok: false, text: "Paste at least one link starting with http(s)://" });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ added: number[]; duplicates: string[]; invalid: string[]; scheduled: number }>("/api/queue", {
        body: { links },
      });
      const parts = [`${res.added.length} added`];
      if (res.duplicates.length) parts.push(`${res.duplicates.length} already in the queue`);
      if (res.invalid.length) parts.push(`${res.invalid.length} invalid`);
      if (res.scheduled) parts.push(`${res.scheduled} scheduled`);
      setMsg({ ok: true, text: parts.join(" · ") });
      if (res.added.length) setText("");
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <textarea
        className="input min-h-24 font-mono text-xs"
        placeholder={"https://www.youtube.com/shorts/…\nhttps://www.instagram.com/reel/…\n(one link per line)"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={busy}>
          {busy ? "Adding…" : "Add to queue"}
        </button>
        {msg ? <span className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</span> : null}
      </div>
    </form>
  );
}
