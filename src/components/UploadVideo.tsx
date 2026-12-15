"use client";

import { upload } from "@vercel/blob/client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api } from "./client-api";

/** Upload your own video file (always works, even when YouTube blocks cloud downloads). */
export function UploadVideo({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!enabled) {
    return <p className="muted">Connect a public Vercel Blob store to enable direct uploads.</p>;
  }

  async function onFile(file: File) {
    setMsg(null);
    if (file.size > 300 * 1024 * 1024) {
      setMsg({ ok: false, text: "Max 300 MB (Instagram's Reels limit)." });
      return;
    }
    const safeName = file.name.replace(/[^\w.\- ]+/g, "_").slice(-120) || "video.mp4";
    try {
      setProgress(0);
      const blob = await upload(`uploads/${safeName}`, file, {
        access: "public",
        handleUploadUrl: "/api/upload",
        multipart: file.size > 50 * 1024 * 1024,
        onUploadProgress: (p) => setProgress(Math.round(p.percentage)),
      });
      await api("/api/queue/upload", { body: { url: blob.url, pathname: blob.pathname, title: safeName.replace(/\.[^.]+$/, "") } });
      setMsg({ ok: true, text: `Uploaded "${safeName}" and added it to the queue.` });
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Upload failed" });
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm"
        className="block w-full text-sm file:mr-3 file:rounded-xl file:border-0 file:bg-zinc-900 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white dark:file:bg-white dark:file:text-zinc-900"
        onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
        disabled={progress !== null}
      />
      {progress !== null ? (
        <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div className="h-full bg-pink-500 transition-all" style={{ width: `${progress}%` }} />
        </div>
      ) : null}
      {msg ? <p className={`text-sm ${msg.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-600"}`}>{msg.text}</p> : null}
    </div>
  );
}
