import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The "database" is a handful of JSON files in the data/ folder of this repository.
 * Every run loads them, changes them in memory, writes back only what changed, and
 * the run commits them (see git.ts). History of every change = git history.
 */

export const DATA_DIR = "data";

export type VideoStatus = "queued" | "publishing" | "posted" | "failed" | "skipped";

export type Video = {
  id: number;
  url: string;
  platform: string;
  externalId: string;
  origin: "issue" | "channel" | "manual";
  issue?: number;
  postNow?: boolean;
  channelId?: string;
  title?: string;
  description?: string;
  channelName?: string;
  thumbnail?: string;
  durationS?: number;
  sourceViews?: number;
  sourcePublishedAt?: string;
  tags?: string[];
  priority: number;
  status: VideoStatus;
  addedAt: string;
  attempts: number;
  nextAttemptAt?: string;
  lastError?: string;
  caption?: string;
  captionBy?: string;
  container?: { id: string; method: "direct" | "release"; createdAt: string; assetId?: number };
  postedAt?: string;
  igMediaId?: string;
  permalink?: string;
  strategyReason?: string;
};

export type ChannelState = {
  input: string;
  channelId: string;
  title?: string;
  handle?: string;
  addedAt: string;
  lastScanAt?: string;
  lastScanResult?: string;
  backfilledAt?: string;
};

export type DaySnapshot = {
  day: string; // local yyyy-mm-dd
  followers?: number;
  mediaCount?: number;
  reach?: number;
  views?: number;
  accountsEngaged?: number;
  totalInteractions?: number;
};

export type PostMetrics = {
  igMediaId: string;
  videoId?: number;
  caption?: string;
  permalink?: string;
  postedAt?: string;
  productType?: string;
  views?: number;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saved?: number;
  totalInteractions?: number;
  avgWatchMs?: number;
  updatedAt?: string;
};

export type AgentName = "strategy" | "performance" | "growth" | "timing";

export type AgentReport = {
  headline: string;
  summary: string;
  insights: string[];
  actions: string[];
  data?: unknown;
  ai: boolean;
  model?: string;
  at: string;
};

export type ActivityEvent = { at: string; level: "info" | "success" | "warn" | "error"; message: string };

export type State = {
  account?: {
    userId: string;
    username?: string;
    name?: string;
    accountType?: string;
    followers?: number;
    mediaCount?: number;
    checkedAt: string;
  };
  token?: { refreshedAt?: string; expiresAt?: string; lastError?: string; lastTryAt?: string; source: "secret" | "refreshed" };
  uploadMethod?: "direct" | "release";
  bestHours?: { hours: number[]; source: string; at: string };
  lastDaily?: string;
  lastChannelScan?: string;
  lastKeepAlive?: string;
  nextId: number;
  issueComments?: Record<string, string>; // issue number -> last notice we posted (avoids repeating)
};

export type Db = {
  videos: Video[];
  channels: Record<string, ChannelState>;
  stats: { days: DaySnapshot[]; posts: Record<string, PostMetrics> };
  reports: Partial<Record<AgentName, AgentReport>>;
  activity: ActivityEvent[];
  state: State;
};

const FILES = {
  videos: "videos.json",
  channels: "channels.json",
  stats: "stats.json",
  reports: "reports.json",
  activity: "activity.json",
  state: "state.json",
} as const;

function emptyDb(): Db {
  return { videos: [], channels: {}, stats: { days: [], posts: {} }, reports: {}, activity: [], state: { nextId: 1 } };
}

const loadedText = new Map<string, string>();

function serialize(value: unknown) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function loadDb(dir = DATA_DIR): Promise<Db> {
  const db = emptyDb();
  const target = db as Record<keyof Db, unknown>;
  for (const [key, file] of Object.entries(FILES) as [keyof Db, string][]) {
    const full = path.join(dir, file);
    let text: string;
    try {
      text = await readFile(full, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw err;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`${full} is not valid JSON (${err instanceof Error ? err.message : err}). Undo the last manual edit of that file.`);
    }
    loadedText.set(full, text);
    const fallback = emptyDb()[key];
    if (Array.isArray(fallback)) target[key] = Array.isArray(parsed) ? parsed : [];
    else target[key] = { ...(fallback as object), ...(parsed && typeof parsed === "object" ? parsed : {}) };
  }
  if (!db.state.nextId) db.state.nextId = Math.max(0, ...db.videos.map((v) => v.id)) + 1;
  return db;
}

/** Writes changed files only. Returns the list of files written. */
export async function saveDb(db: Db, dir = DATA_DIR): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const written: string[] = [];
  db.activity = db.activity.slice(-300);
  db.stats.days = db.stats.days.slice(-400);
  for (const [key, file] of Object.entries(FILES) as [keyof Db, string][]) {
    const full = path.join(dir, file);
    const text = serialize(db[key]);
    if (loadedText.get(full) === text) continue;
    await writeFile(full, text);
    loadedText.set(full, text);
    written.push(full);
  }
  return written;
}

export async function writeIfChanged(file: string, text: string): Promise<boolean> {
  let old: string | null = null;
  try {
    old = await readFile(file, "utf8");
  } catch {
    old = null;
  }
  if (old === text) return false;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return true;
}

export function newVideoId(db: Db) {
  const id = db.state.nextId;
  db.state.nextId += 1;
  return id;
}
