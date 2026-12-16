import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { BIN_DIR, download, run } from "./tools";

/**
 * YouTube refuses downloads from GitHub's servers ("Sign in to confirm you're not a bot").
 * Tested on GitHub-hosted runners: going through Cloudflare's free WARP network works.
 * This starts WARP as a local SOCKS5 proxy in user space (no root, nothing installed
 * system-wide) and only yt-dlp's YouTube requests use it.
 *
 * Tools (pinned versions, checksums verified):
 *   wgcf      https://github.com/ViRb3/wgcf          creates a free WARP profile
 *   wireproxy https://github.com/windtf/wireproxy    runs WireGuard as a SOCKS5 proxy
 */

const WGCF = {
  url: "https://github.com/ViRb3/wgcf/releases/download/v2.3.1/wgcf_2.3.1_linux_amd64",
  sha256: "4fb7a136aa470ece11d17949c7db07b040ec9c604742dc8680bcf1889f85d0c8",
};
const WIREPROXY = {
  url: "https://github.com/windtf/wireproxy/releases/download/v1.1.3/wireproxy_linux_amd64.tar.gz",
  sha256: "e88c1d090740373fc606c1bafd81d9a5eadc642cce5667616e20e9d7a444f51c",
};

export type Proxy = { url: string; stop: () => Promise<void> };

let active: Promise<Proxy | null> | null = null;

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

async function ensureTools() {
  const wgcf = path.join(BIN_DIR, "wgcf");
  const wireproxy = path.join(BIN_DIR, "wireproxy");
  const { stat } = await import("node:fs/promises");
  const exists = async (f: string) => stat(f).then(() => true, () => false);
  if (!(await exists(wgcf))) await download(WGCF.url, wgcf, { sha256: WGCF.sha256, executable: true });
  if (!(await exists(wireproxy))) {
    const tgz = path.join(BIN_DIR, "wireproxy.tar.gz");
    await download(WIREPROXY.url, tgz, { sha256: WIREPROXY.sha256 });
    const r = await run("tar", ["-xzf", tgz, "-C", BIN_DIR, "wireproxy"], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(`Could not unpack wireproxy: ${r.stderr.slice(0, 200)}`);
    await rm(tgz, { force: true });
  }
  return { wgcf, wireproxy };
}

/** Checks the proxy really exits through WARP (Cloudflare's trace says warp=on). */
async function warpOn(port: number): Promise<boolean> {
  const r = await run("curl", ["-s", "--max-time", "5", "--socks5", `127.0.0.1:${port}`, "https://1.1.1.1/cdn-cgi/trace"], { timeoutMs: 15_000 }).catch(
    () => null,
  );
  return Boolean(r && /warp=(on|plus)/.test(r.stdout));
}

async function start(): Promise<Proxy | null> {
  if (os.platform() !== "linux" || os.arch() !== "x64") return null;
  const { wgcf, wireproxy } = await ensureTools();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "reelpilot-warp-"));
    let child: ChildProcess | null = null;
    try {
      const reg = await run(wgcf, ["register", "--accept-tos"], { cwd: dir, timeoutMs: 60_000 });
      if (reg.code !== 0) throw new Error(`register: ${(reg.stderr || reg.stdout).slice(-200)}`);
      const gen = await run(wgcf, ["generate"], { cwd: dir, timeoutMs: 60_000 });
      if (gen.code !== 0) throw new Error(`generate: ${(gen.stderr || gen.stdout).slice(-200)}`);
      const port = await freePort();
      const conf = path.join(dir, "wireproxy.conf");
      await writeFile(conf, `WGConfig = ${path.join(dir, "wgcf-profile.conf")}\n\n[Socks5]\nBindAddress = 127.0.0.1:${port}\n`);
      child = spawn(wireproxy, ["-c", conf], { stdio: "ignore" });
      const started = child;
      for (let i = 0; i < 20; i++) {
        if (await warpOn(port)) {
          return {
            url: `socks5://127.0.0.1:${port}`,
            stop: async () => {
              started.kill("SIGTERM");
              await rm(dir, { recursive: true, force: true });
            },
          };
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error("no WARP connection");
    } catch (err) {
      child?.kill("SIGKILL");
      await rm(dir, { recursive: true, force: true });
      console.warn(`WARP attempt ${attempt} failed: ${err instanceof Error ? err.message : err}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  return null;
}

/** Starts (once per run) and returns the WARP proxy, or null if it could not connect. */
export function warpProxy(): Promise<Proxy | null> {
  if (!active) active = start().catch(() => null);
  return active;
}

export async function stopWarp() {
  if (!active) return;
  const p = await active;
  active = null;
  await p?.stop();
}
