"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client-api";

type Account = {
  username: string | null;
  account_type: string | null;
  profile_picture_url: string | null;
  followers_count: number | null;
  status: string;
  last_error: string | null;
  token_expires_at: string | null;
  connected_via: string;
} | null;

export function InstagramConnect({ account, oauth, redirectUri }: { account: Account; oauth: boolean; redirectUri: string }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const res = await api<{ account: Account }>("/api/instagram", { body: { token } });
      setMsg({ ok: true, text: `Connected @${res.account?.username}` });
      setToken("");
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Failed" });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm("Disconnect Instagram? Scheduled reels will wait until you reconnect.")) return;
    await api("/api/instagram", { method: "DELETE" });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {account ? (
        <div className="flex items-center gap-3">
          {account.profile_picture_url ? (
            <img src={account.profile_picture_url} alt="" referrerPolicy="no-referrer" className="h-12 w-12 rounded-full object-cover" />
          ) : (
            <div className="h-12 w-12 rounded-full bg-zinc-200 dark:bg-zinc-800" />
          )}
          <div className="min-w-0 flex-1">
            <div className="font-semibold">@{account.username}</div>
            <div className="text-xs text-zinc-500">
              {account.account_type ?? "professional"} · {account.followers_count ?? "?"} followers · connected via {account.connected_via}
              {account.token_expires_at ? ` · token valid until ${new Date(account.token_expires_at).toLocaleDateString()}` : ""} (auto-renewed)
            </div>
            {account.status !== "ok" || account.last_error ? (
              <div className="text-xs text-red-600">Warning: {account.last_error ?? "Needs reconnecting"}</div>
            ) : null}
          </div>
          <button className="btn-danger btn-sm" onClick={disconnect}>
            Disconnect
          </button>
        </div>
      ) : (
        <p className="text-sm">
          Needs an Instagram <b>Professional</b> account (Creator or Business — free to switch in the Instagram app).
        </p>
      )}

      {oauth ? (
        <div className="space-y-1">
          <a href="/api/instagram/connect" className="btn-primary">
            {account ? "Reconnect with Instagram" : "Connect with Instagram"}
          </a>
          <p className="text-xs text-zinc-500">
            Redirect URI to add in Meta dashboard &gt; Instagram &gt; API setup with Instagram login &gt; Business login settings:{" "}
            <code className="select-all break-all">{redirectUri}</code>
          </p>
        </div>
      ) : null}

      <form onSubmit={connect} className="space-y-2">
        <label className="label">{oauth ? "…or paste an access token" : "Paste an Instagram access token"}</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className="input font-mono text-xs" type="password" placeholder="IGAA… (from Meta dashboard &gt; Generate token)" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
          <button className="btn" disabled={busy || token.trim().length < 20}>
            {busy ? "Checking…" : "Save token"}
          </button>
        </div>
        <p className="text-xs text-zinc-500">
          Meta App Dashboard &gt; your app &gt; Instagram &gt; API setup with Instagram login &gt; “Generate token” next to your account. The token is encrypted
          before it is stored and refreshed automatically before it expires.
        </p>
      </form>
      {msg ? <p className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</p> : null}
    </div>
  );
}
