"use client";

import { useState } from "react";
import { api } from "./client-api";

type Res = { ok: boolean; provider?: string; model?: string; text?: string; attempts?: string[]; ms: number };

export function TestAi() {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Res | null>(null);
  return (
    <div className="space-y-2">
      <button
        className="btn"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setRes(await api<Res>("/api/ai/test", { body: {} }));
          } catch (err) {
            setRes({ ok: false, attempts: [err instanceof Error ? err.message : "failed"], ms: 0 });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Asking the AI…" : "Test AI connection"}
      </button>
      {res ? (
        res.ok ? (
          <p className="text-sm text-emerald-700 dark:text-emerald-400">
            ✓ {res.provider} / {res.model} answered in {(res.ms / 1000).toFixed(1)}s: “{res.text}”
          </p>
        ) : (
          <div className="text-sm text-red-600">
            No provider answered. Captions and reports fall back to templates.
            <ul className="mt-1 list-disc pl-5 text-xs">
              {(res.attempts ?? []).slice(0, 6).map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )
      ) : null}
    </div>
  );
}
