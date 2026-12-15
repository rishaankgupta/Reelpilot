import { spawn } from "node:child_process";
import { chmod, mkdir, rename, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Worker-only helpers (never imported by the Next.js app): locating ffmpeg / yt-dlp
 * and running them without a shell (arguments are passed as an array, so pasted
 * URLs can never be interpreted as shell commands).
 */

export type RunResult = { code: number; stdout: string; stderr: string };

export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const cap = (s: string, add: string) => (s.length > 2_000_000 ? s : s + add);
    child.stdout.on("data", (d) => (stdout = cap(stdout, d.toString())));
    child.stderr.on("data", (d) => (stderr = cap(stderr, d.toString())));
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`${path.basename(cmd)} timed out after ${Math.round((opts.timeoutMs ?? 0) / 1000)}s`));
        }, opts.timeoutMs)
      : null;
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

let ffmpegCached: string | null = null;

export async function ffmpegPath(): Promise<string> {
  if (ffmpegCached) return ffmpegCached;
  const fromEnv = process.env.FFMPEG_PATH?.trim();
  if (fromEnv) return (ffmpegCached = fromEnv);
  try {
    const mod = (await import("ffmpeg-static")) as { default?: string | null };
    if (mod.default) {
      await stat(mod.default);
      return (ffmpegCached = mod.default);
    }
  } catch {
    // fall back to PATH
  }
  return (ffmpegCached = "ffmpeg");
}

let filtersCached: Set<string> | null = null;

export async function ffmpegFilters(): Promise<Set<string>> {
  if (filtersCached) return filtersCached;
  const res = await run(await ffmpegPath(), ["-hide_banner", "-filters"], { timeoutMs: 30_000 });
  const set = new Set<string>();
  for (const line of res.stdout.split("\n")) {
    const m = line.match(/^\s*[TSC.]{3}\s+(\S+)\s/);
    if (m) set.add(m[1]);
  }
  return (filtersCached = set);
}

function ytDlpAsset(): string {
  const platform = os.platform();
  const arch = os.arch();
  if (platform === "win32") return "yt-dlp.exe";
  if (platform === "darwin") return "yt-dlp_macos";
  if (platform === "linux" && arch === "arm64") return "yt-dlp_linux_aarch64";
  return "yt-dlp_linux";
}

let ytDlpCached: string | null = null;

/** Uses YTDLP_PATH, else keeps a fresh official yt-dlp build in .cache/bin (YouTube changes often). */
export async function ytDlpPath(): Promise<string> {
  if (ytDlpCached) return ytDlpCached;
  const fromEnv = process.env.YTDLP_PATH?.trim();
  if (fromEnv) return (ytDlpCached = fromEnv);
  const dir = path.resolve(process.env.REELPILOT_CACHE_DIR || ".cache", "bin");
  const file = path.join(dir, os.platform() === "win32" ? "yt-dlp.exe" : "yt-dlp");
  try {
    const s = await stat(file);
    if (Date.now() - s.mtimeMs < 2 * 24 * 3600 * 1000 && s.size > 1_000_000) return (ytDlpCached = file);
  } catch {
    // not cached yet
  }
  try {
    await mkdir(dir, { recursive: true });
    const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytDlpAsset()}`;
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const tmp = `${file}.download`;
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
    await chmod(tmp, 0o755);
    await rename(tmp, file);
    console.log(`Downloaded latest yt-dlp (${ytDlpAsset()}).`);
    return (ytDlpCached = file);
  } catch (err) {
    try {
      await stat(file);
      console.warn("Could not update yt-dlp, using the cached copy:", err instanceof Error ? err.message : err);
      return (ytDlpCached = file);
    } catch {
      console.warn("Could not download yt-dlp, trying the one on PATH:", err instanceof Error ? err.message : err);
      return (ytDlpCached = "yt-dlp");
    }
  }
}
