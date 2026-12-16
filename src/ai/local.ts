import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BIN_DIR, CACHE_DIR, download, run } from "../media/tools";

/**
 * Built-in free AI: a small open model (Qwen3-4B-Instruct, Apache-2.0) run with llama.cpp
 * on the GitHub runner's CPU. No API key, no account, nothing leaves the runner.
 * Measured on a GitHub-hosted runner (4 CPUs): ~10 s per caption.
 * The 2.5 GB model is downloaded once from Hugging Face and then kept in the Actions cache.
 */

const LLAMA = {
  url: "https://github.com/ggml-org/llama.cpp/releases/download/b13362/llama-b13362-bin-ubuntu-x64.tar.gz",
  sha256: "e0dbffdcf5ac994241bd339104d1da30518addcc78fb6f7f4a3045d364d8d754",
  dir: "llama-b13362",
};

const MODEL = {
  url: "https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
  sha256: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
  file: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
  label: "Qwen3-4B (built-in, runs on GitHub)",
};

export const MODELS_DIR = path.join(CACHE_DIR, "models");

export function localAiSupported() {
  return os.platform() === "linux" && os.arch() === "x64" && process.env.REELPILOT_LOCAL_AI !== "0";
}

const exists = (f: string) => stat(f).then(
  () => true,
  () => false,
);

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function ensureFiles() {
  const server = path.join(BIN_DIR, LLAMA.dir, "llama-server");
  if (!(await exists(server))) {
    const tgz = path.join(BIN_DIR, "llama.tar.gz");
    await download(LLAMA.url, tgz, { sha256: LLAMA.sha256 });
    const r = await run("tar", ["-xzf", tgz, "-C", BIN_DIR], { timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`Could not unpack llama.cpp: ${r.stderr.slice(0, 200)}`);
  }
  const model = path.join(MODELS_DIR, MODEL.file);
  if (!(await exists(model))) {
    await mkdir(MODELS_DIR, { recursive: true });
    console.log("Downloading the built-in AI model (2.5 GB, once)...");
    await download(MODEL.url, model, { sha256: MODEL.sha256, timeoutMs: 30 * 60_000 });
    await writeFile(path.join(MODELS_DIR, ".new"), new Date().toISOString()); // tells the workflow to cache it
  }
  return { server, model };
}

let started: Promise<{ baseUrl: string; label: string } | null> | null = null;
let child: ChildProcess | null = null;

async function start() {
  if (!localAiSupported()) return null;
  const { server, model } = await ensureFiles();
  const port = await freePort();
  const threads = String(Math.max(1, os.availableParallelism()));
  child = spawn(server, ["-m", model, "--host", "127.0.0.1", "--port", String(port), "-t", threads, "-c", "6144", "--no-webui"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr?.on("data", (d) => (log = (log + d).slice(-4000)));
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) throw new Error(`The built-in AI stopped: ${log.slice(-400)}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return { baseUrl, label: MODEL.label };
    } catch {
      // still loading
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The built-in AI did not start within 2 minutes.");
}

/** Starts the local model once per run (on first use). Returns null if unavailable. */
export function localAi(): Promise<{ baseUrl: string; label: string } | null> {
  if (!started) {
    started = start().catch((err) => {
      console.warn(`Built-in AI unavailable: ${err instanceof Error ? err.message : err}`);
      return null;
    });
  }
  return started;
}

export function stopLocalAi() {
  child?.kill("SIGTERM");
  child = null;
  started = null;
}
