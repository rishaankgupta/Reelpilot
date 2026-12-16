import { createWriteStream } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ShortInfo } from "../youtube";
import { ffmpegPath, run, ytDlpPath } from "./tools";
import { warpProxy } from "./warp";

export class DownloadError extends Error {
  /** permanent = retrying will not help (private, deleted, unsupported...). */
  permanent: boolean;
  blocked: boolean;
  constructor(message: string, opts: { permanent?: boolean; blocked?: boolean } = {}) {
    super(message);
    this.name = "DownloadError";
    this.permanent = Boolean(opts.permanent);
    this.blocked = Boolean(opts.blocked);
  }
}

export type SourceInfo = {
  title?: string;
  description?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  view_count?: number;
  like_count?: number;
  tags?: string[];
  thumbnail?: string;
};

async function cookiesFile(workDir: string): Promise<string | null> {
  const raw = process.env.YTDLP_COOKIES?.trim();
  if (!raw) return null;
  // Optional secret: Netscape cookies.txt content, or base64 of it.
  const text = raw.includes("\t") || raw.startsWith("#") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const file = path.join(workDir, "cookies.txt");
  await writeFile(file, text.endsWith("\n") ? text : `${text}\n`, { mode: 0o600 });
  return file;
}

function commonArgs(): string[] {
  // yt-dlp needs a JavaScript runtime for YouTube; the Node.js running ReelPilot works.
  return ["--no-playlist", "--no-progress", "--no-warnings", "--socket-timeout", "30", "--retries", "3", "--js-runtimes", `node:${process.execPath}`];
}

function classify(stderr: string): DownloadError {
  const s = stderr.replace(/\s+/g, " ");
  const line = (s.match(/ERROR:.*?(?=ERROR:|$)/)?.[0] ?? s).slice(0, 300);
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(s)) {
    return new DownloadError("YouTube blocked the download from GitHub's servers (\"confirm you're not a bot\").", { blocked: true });
  }
  if (/empty media response|login required|requires? (a )?login|rate-limit reached/i.test(s)) {
    return new DownloadError(`The site asked for a login or rate-limited the download. (${line})`, { blocked: true });
  }
  if (/Private video|Video unavailable|has been removed|account.*terminated|not available in your country|Unsupported URL|members-only|This content isn.?t available/i.test(s)) {
    return new DownloadError(`This video cannot be downloaded: ${line}`, { permanent: true });
  }
  return new DownloadError(`Download failed: ${line || "unknown error"}`);
}

async function ytDlp(url: string, workDir: string, proxy: string | null) {
  const args = [
    ...commonArgs(),
    "--ffmpeg-location",
    await ffmpegPath(),
    "-f",
    "bv*[height<=1920]+ba/b[height<=1920]/bv*+ba/b",
    "-S",
    "res:1080,fps:60,vcodec:h264,acodec:aac",
    "--merge-output-format",
    "mp4",
    "--max-filesize",
    "1G",
    "--write-info-json",
    "--restrict-filenames",
    "-o",
    "source.%(ext)s",
  ];
  if (proxy) args.push("--proxy", proxy);
  const cookies = await cookiesFile(workDir);
  if (cookies) args.push("--cookies", cookies);
  args.push("--", url);
  return run(await ytDlpPath(), args, { cwd: workDir, timeoutMs: 15 * 60_000 });
}

async function collect(workDir: string): Promise<{ file: string; info: SourceInfo }> {
  const files = await readdir(workDir);
  const media = files.find((f) => f.startsWith("source.") && /\.(mp4|mkv|webm|mov|m4v)$/i.test(f));
  if (!media) throw new DownloadError("The download finished but produced no video file.");
  let info: SourceInfo = {};
  const infoFile = files.find((f) => f.endsWith(".info.json"));
  if (infoFile) {
    try {
      info = JSON.parse(await readFile(path.join(workDir, infoFile), "utf8")) as SourceInfo;
    } catch {
      info = {};
    }
  }
  return { file: path.join(workDir, media), info };
}

/** Downloads a link with yt-dlp. For YouTube, retries through WARP when GitHub's IP is blocked. */
export async function downloadLink(url: string, platform: string, workDir: string, opts: { warp: boolean }) {
  const first = await ytDlp(url, workDir, null);
  if (first.code === 0) return { ...(await collect(workDir)), via: "direct" };
  const err = classify(first.stderr || first.stdout);
  if (!(err.blocked && opts.warp && platform === "youtube")) throw err;
  const proxy = await warpProxy();
  if (!proxy) throw new DownloadError(`${err.message} The WARP route could not connect this time; will retry on the next run.`, { blocked: true });
  const second = await ytDlp(url, workDir, proxy.url);
  if (second.code === 0) return { ...(await collect(workDir)), via: "warp" };
  const err2 = classify(second.stderr || second.stdout);
  throw new DownloadError(`${err2.message} (also failed through WARP)`, { blocked: err2.blocked, permanent: err2.permanent });
}

/** Downloads a video file you attached to an issue (github.com/user-attachments/...). */
export async function downloadAttachment(url: string, workDir: string): Promise<string> {
  const headers: Record<string, string> = {};
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`; // needed in private repos
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new DownloadError(`Could not fetch the attached file (HTTP ${res.status}).`, { permanent: res.status === 404 });
  const type = res.headers.get("content-type") ?? "";
  if (/text\/html/.test(type)) throw new DownloadError("The attachment link did not return a video file.", { permanent: true });
  const file = path.join(workDir, "source.mp4");
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(file));
  if ((await stat(file)).size < 10_000) throw new DownloadError("The attached file is empty or too small.", { permanent: true });
  return file;
}

/** Lists a channel's Shorts tab with yt-dlp (used once per channel to find older Shorts). */
export async function listShortsWithYtDlp(channelId: string, handle: string | null, max: number): Promise<ShortInfo[]> {
  const url = handle ? `https://www.youtube.com/${handle}/shorts` : `https://www.youtube.com/channel/${channelId}/shorts`;
  const args = [...commonArgs(), "--flat-playlist", "-J", "--playlist-end", String(max), "--", url];
  let res = await run(await ytDlpPath(), args, { timeoutMs: 5 * 60_000 });
  if (res.code !== 0 && classify(res.stderr).blocked) {
    const proxy = await warpProxy();
    if (proxy) res = await run(await ytDlpPath(), ["--proxy", proxy.url, ...args], { timeoutMs: 5 * 60_000 });
  }
  if (res.code !== 0) throw classify(res.stderr);
  const data = JSON.parse(res.stdout) as { channel?: string; entries?: { id: string; title?: string; view_count?: number }[] };
  return (data.entries ?? []).map((e) => ({
    videoId: e.id,
    url: `https://www.youtube.com/shorts/${e.id}`,
    title: e.title ?? "",
    description: "",
    publishedAt: null,
    views: e.view_count ?? null,
    likes: null,
    durationS: null,
    thumbnail: `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`,
    tags: [],
    channelTitle: data.channel ?? null,
  }));
}
