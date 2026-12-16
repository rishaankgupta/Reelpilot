import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { redact } from "./log";

/**
 * Small GitHub REST client using the workflow's own GITHUB_TOKEN (no personal token needed).
 * Used for: reading your "add a reel" issues, replying to them, and a temporary
 * release file when Instagram needs a public link to the video.
 */

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const TEMP_TAG = "reelpilot-uploads";

export function repo(): string {
  return process.env.GITHUB_REPOSITORY ?? "";
}

function api() {
  return (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
}

function uploadsApi() {
  return (process.env.REELPILOT_UPLOADS_URL || "https://uploads.github.com").replace(/\/+$/, "");
}

export function githubAvailable() {
  return Boolean(process.env.GITHUB_TOKEN && repo());
}

export function repoUrl(): string {
  const server = (process.env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
  return repo() ? `${server}/${repo()}` : "";
}

type EventPayload = {
  issue?: { number: number; author_association?: string };
  repository?: { private?: boolean; default_branch?: string };
};

let cachedEvent: EventPayload | null | undefined;

export function eventPayload(): EventPayload | null {
  if (cachedEvent !== undefined) return cachedEvent;
  try {
    cachedEvent = process.env.GITHUB_EVENT_PATH ? (JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) as EventPayload) : null;
  } catch {
    cachedEvent = null;
  }
  return cachedEvent;
}

let publicRepo: Promise<boolean> | null = null;

/** Public repos get unlimited free Actions minutes (so the bot may wait for the exact posting time)
 *  and their release files are public (needed for one of the two upload paths). */
export function repoIsPublic(): Promise<boolean> {
  if (!publicRepo) {
    publicRepo = (async () => {
      const p = eventPayload()?.repository?.private;
      if (typeof p === "boolean") return !p; // issue / manual runs include it
      if (!githubAvailable()) return false;
      try {
        return (await gh<{ private: boolean }>("GET", `/repos/${repo()}`)).private === false;
      } catch {
        return false;
      }
    })();
  }
  return publicRepo;
}

async function gh<T>(method: string, pathOrUrl: string, body?: unknown): Promise<T> {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${api()}${pathOrUrl}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub API ${method} ${redact(url.replace(api(), ""))}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export type Issue = { number: number; title: string; body: string; author: string; createdAt: string; url: string };

/** Open issues written by you or collaborators (issues from strangers are ignored). */
export async function openTrustedIssues(): Promise<Issue[]> {
  if (!githubAvailable()) return [];
  const out: Issue[] = [];
  for (let page = 1; page <= 5; page++) {
    type Raw = {
      number: number;
      title: string;
      body: string | null;
      author_association: string;
      user: { login: string } | null;
      created_at: string;
      html_url: string;
      pull_request?: unknown;
    };
    const items = await gh<Raw[]>("GET", `/repos/${repo()}/issues?state=open&per_page=100&page=${page}&sort=created&direction=asc`);
    for (const i of items) {
      if (i.pull_request) continue;
      if (!TRUSTED.has(i.author_association)) continue;
      out.push({ number: i.number, title: i.title ?? "", body: i.body ?? "", author: i.user?.login ?? "", createdAt: i.created_at, url: i.html_url });
    }
    if (items.length < 100) break;
  }
  return out;
}

export async function commentIssue(number: number, body: string) {
  if (!githubAvailable()) return;
  await gh("POST", `/repos/${repo()}/issues/${number}/comments`, { body });
}

export async function closeIssue(number: number, reason: "completed" | "not_planned" = "completed") {
  if (!githubAvailable()) return;
  await gh("PATCH", `/repos/${repo()}/issues/${number}`, { state: "closed", state_reason: reason });
}

// ------------------------------------------------------------------ temporary public file

type Release = { id: number; upload_url: string; assets: { id: number; name: string; created_at: string; browser_download_url: string }[] };

async function tempRelease(): Promise<Release> {
  try {
    return await gh<Release>("GET", `/repos/${repo()}/releases/tags/${TEMP_TAG}`);
  } catch (err) {
    if (!/HTTP 404/.test(String(err))) throw err;
  }
  return gh<Release>("POST", `/repos/${repo()}/releases`, {
    tag_name: TEMP_TAG,
    name: "ReelPilot temporary uploads",
    body: "Used only while Instagram downloads a finished reel. Files here are deleted automatically right after posting.",
    prerelease: true,
  });
}

/** Uploads the video as a release file and returns a direct public URL (valid ~1 hour). */
export async function uploadTempFile(file: string, name: string): Promise<{ assetId: number; url: string }> {
  const release = await tempRelease();
  const body = await readFile(file); // reels are < 300 MB; runners have 16 GB RAM
  const res = await fetch(`${uploadsApi()}/repos/${repo()}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "video/mp4",
    },
    body,
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Release upload failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  const asset = JSON.parse(text) as { id: number; browser_download_url: string };
  // Hand Instagram the final (signed) file URL instead of a redirect.
  let url = asset.browser_download_url;
  try {
    const head = await fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const location = head.headers.get("location");
    if (head.status >= 300 && head.status < 400 && location) url = location;
  } catch {
    // keep the github.com URL
  }
  return { assetId: asset.id, url };
}

export async function deleteTempFile(assetId: number | undefined) {
  if (!assetId || !githubAvailable()) return;
  try {
    await gh("DELETE", `/repos/${repo()}/releases/assets/${assetId}`);
  } catch (err) {
    if (!/HTTP 404/.test(String(err))) console.warn(`Could not delete temporary file ${assetId}: ${String(err).slice(0, 200)}`);
  }
}

/**
 * GitHub pauses scheduled workflows in public repos after 60 days without activity.
 * Re-enabling the workflow once a week keeps the hourly schedule running indefinitely.
 */
export async function keepScheduleAlive(): Promise<boolean> {
  if (!githubAvailable()) return false;
  try {
    await gh("PUT", `/repos/${repo()}/actions/workflows/reelpilot.yml/enable`);
    return true;
  } catch {
    return false;
  }
}

/** Deletes leftover temporary files (e.g. from a run that was cancelled). */
export async function cleanupTempFiles(olderThanMinutes = 90) {
  if (!githubAvailable()) return 0;
  let release: Release;
  try {
    release = await gh<Release>("GET", `/repos/${repo()}/releases/tags/${TEMP_TAG}`);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const a of release.assets ?? []) {
    if (Date.now() - new Date(a.created_at).getTime() > olderThanMinutes * 60_000) {
      await deleteTempFile(a.id);
      removed++;
    }
  }
  return removed;
}
