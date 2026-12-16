import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Helpers to run ffmpeg / yt-dlp / other tools. Arguments are always passed as an array
 * (never through a shell), so a pasted link can never be run as a command.
 */

export const CACHE_DIR = path.resolve(process.env.REELPILOT_CACHE_DIR || ".cache");
export const BIN_DIR = path.join(CACHE_DIR, "bin");

export type RunResult = { code: number; stdout: string; stderr: string };

export function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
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

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/** Marks the tools cache as changed so the workflow saves it for the next runs. */
async function markUpdated(dir: string) {
  await writeFile(path.join(dir, ".updated"), new Date().toISOString());
}

/** Downloads a file (optionally verifying its SHA-256) into `dest` atomically. */
export async function download(url: string, dest: string, opts: { sha256?: string; timeoutMs?: number; executable?: boolean } = {}) {
  await mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(opts.timeoutMs ?? 10 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(tmp));
  if (opts.sha256) {
    const got = await sha256File(tmp);
    if (got !== opts.sha256) {
      await rm(tmp, { force: true });
      throw new Error(`Checksum mismatch for ${path.basename(dest)} (expected ${opts.sha256.slice(0, 12)}…, got ${got.slice(0, 12)}…)`);
    }
  }
  if (opts.executable) await chmod(tmp, 0o755);
  await rename(tmp, dest);
  await markUpdated(path.dirname(dest));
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

function ytDlpAsset(): string {
  if (os.platform() === "win32") return "yt-dlp.exe";
  if (os.platform() === "darwin") return "yt-dlp_macos";
  if (os.platform() === "linux" && os.arch() === "arm64") return "yt-dlp_linux_aarch64";
  return "yt-dlp_linux";
}

let ytDlpCached: string | null = null;

/** Keeps a fresh official yt-dlp build (YouTube changes often, so it is refreshed every 2 days). */
export async function ytDlpPath(): Promise<string> {
  if (ytDlpCached) return ytDlpCached;
  const fromEnv = process.env.YTDLP_PATH?.trim();
  if (fromEnv) return (ytDlpCached = fromEnv);
  const file = path.join(BIN_DIR, os.platform() === "win32" ? "yt-dlp.exe" : "yt-dlp");
  try {
    const s = await stat(file);
    if (Date.now() - s.mtimeMs < 2 * 86_400_000 && s.size > 1_000_000) return (ytDlpCached = file);
  } catch {
    // not downloaded yet
  }
  try {
    await download(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytDlpAsset()}`, file, { executable: true });
    return (ytDlpCached = file);
  } catch (err) {
    try {
      await stat(file);
      console.warn(`Could not update yt-dlp, using the cached copy: ${err instanceof Error ? err.message : err}`);
      return (ytDlpCached = file);
    } catch {
      return (ytDlpCached = "yt-dlp");
    }
  }
}
