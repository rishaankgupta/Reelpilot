"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, summarize } from "./client-api";

/** Button that POSTs to an API route, shows the result, and refreshes server data. */
export function ActionButton({
  endpoint,
  body,
  method = "POST",
  label,
  busyLabel,
  className = "btn",
  confirm,
  showResult = true,
}: {
  endpoint: string;
  body?: unknown;
  method?: "POST" | "PUT" | "PATCH" | "DELETE";
  label: string;
  busyLabel?: string;
  className?: string;
  confirm?: string;
  showResult?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function go() {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ result?: unknown; worker?: string }>(endpoint, { method, body: body ?? {} });
      const text = res.worker ?? (res.result !== undefined ? summarize(res.result) : "Done");
      setMsg({ ok: true, text });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button className={className} onClick={go} disabled={busy}>
        {busy ? (busyLabel ?? "Working…") : label}
      </button>
      {showResult && msg ? (
        <span className={`max-w-md break-words text-xs ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
          {msg.text}
        </span>
      ) : null}
    </span>
  );
}
