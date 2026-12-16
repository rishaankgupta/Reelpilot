import { createWriteStream } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ShortInfo } from "../youtube";
import { ffmpegPath, run, ytDlpPath } from "./tools";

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
  width?: number;
  height?: number;
  view_count?: number;
  like_count?: number;
  tags?: string[];
  thumbnail?: string;
  timestamp?: number;
};

async function cookiesFile(workDir: string): Promise<string | null> {
  const raw = process.env.YTDLP_COOKIES?.trim();
  if (!raw) return null;
  // Accept the Netscape cookies.txt content directly, or base64 of it.
  const text = raw.includes("\t") || raw.startsWith("#") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const file = path.join(workDir, "cookies.txt");
  await writeFile(file, text.endsWith("\n") ? text : `${text}\n`, { mode: 0o600 });
  return file;
}

function commonArgs(): string[] {
  const args = ["--no-playlist", "--no-progress", "--no-warnings", "--socket-timeout", "30", "--retries", "3"];
  // yt-dlp needs a JavaScript runtime for YouTube; Node 22+ (the one running this worker) is supported.
  args.push("--js-runtimes", `node:${process.execPath}`);
  if (process.env.YTDLP_PROXY?.trim()) args.push("--proxy", process.env.YTDLP_PROXY.trim());
  return args;
}

function classify(stderr: string): DownloadError {
  const s = stderr.replace(/\s+/g, " ");
  const line = (s.match(/ERROR:[^]*?(?=(ERROR:|$))/)?.[0] ?? s).slice(0, 400);
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(s)) {
    return new DownloadError(
      "YouTube blocked this cloud server's IP ('confirm you're not a bot'). Fix: add YTDLP_COOKIES to the GitHub secrets, run the worker on your own computer (npm run worker -- loop), or upload the file manually.",
      { blocked: true },
    );
  }
  if (/empty media response|login required|requires? (a )?login|rate-limit reached/i.test(s)) {
    return new DownloadError(
      `The site requires login or rate-limited this server. Add YTDLP_COOKIES or run the worker locally. (${line})`,
      { blocked: true },
    );
  }
  if (/Private video|Video unavailable|has been removed|account.*terminated|not available in your country|Unsupported URL|members-only|This content isn.?t available/i.test(s)) {
    return new DownloadError(`Video cannot be downloaded: ${line}`, { permanent: true });
  }
  return new DownloadError(`Download failed: ${line || "unknown error"}`);
}

/** Downloads a link with yt-dlp into workDir. Returns the media file and yt-dlp metadata. */
export async function downloadWithYtDlp(url: string, workDir: string): Promise<{ file: string; info: SourceInfo }> {
  const bin = await ytDlpPath();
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
  const cookies = await cookiesFile(workDir);
  if (cookies) args.push("--cookies", cookies);
  args.push("--", url);
  const res = await run(bin, args, { cwd: workDir, timeoutMs: 15 * 60_000 });
  if (res.code !== 0) throw classify(res.stderr || res.stdout);
  const files = await readdir(workDir);
  const media = files.find((f) => f.startsWith("source.") && /\.(mp4|mkv|webm|mov|m4v)$/i.test(f));
  if (!media) throw new DownloadError("yt-dlp finished but no video file was produced.");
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

/** Downloads a file that was uploaded to Blob from the dashboard. */
export async function downloadHttp(url: string, workDir: string): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new DownloadError(`Could not fetch uploaded file (HTTP ${res.status})`);
  const ext = (new URL(url).pathname.match(/\.(mp4|mov|m4v|webm|mkv)$/i)?.[1] ?? "mp4").toLowerCase();
  const file = path.join(workDir, `source.${ext}`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(file));
  const s = await stat(file);
  if (s.size < 1000) throw new DownloadError("Uploaded file is empty.", { permanent: true });
  return file;
}

/** Lists a channel's Shorts tab with yt-dlp (worker-only backfill when no YouTube API key is set). */
export async function listShortsWithYtDlp(channelId: string, handle: string | null, max: number): Promise<ShortInfo[]> {
  const bin = await ytDlpPath();
  const url = handle ? `https://www.youtube.com/${handle}/shorts` : `https://www.youtube.com/channel/${channelId}/shorts`;
  const res = await run(bin, [...commonArgs(), "--flat-playlist", "-J", "--playlist-end", String(max), "--", url], {
    timeoutMs: 5 * 60_000,
  });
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
