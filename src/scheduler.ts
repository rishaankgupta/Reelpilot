import { DateTime } from "luxon";
import type { Config } from "./config";
import type { Db, Video } from "./store";
import { atLocal, dayBounds, hhmm } from "./time";

/** Generic best hours for Reels (local time, best first). Replaced by the timing agent once you have data. */
export const DEFAULT_BEST_HOURS = [19, 12, 9, 21, 17, 15, 11, 20, 13, 8, 18, 22, 10, 14, 16, 7, 23, 6];

/** Posting times ("HH:mm") for one day. */
export function slotTimes(cfg: Config, db: Db): string[] {
  const count = cfg.reels_per_day;
  if (count <= 0) return [];
  if (Array.isArray(cfg.post_times)) return cfg.post_times.slice(0, count);
  const best = db.state.bestHours?.hours?.length ? db.state.bestHours.hours : DEFAULT_BEST_HOURS;
  const ranked = [...new Set([...best, ...DEFAULT_BEST_HOURS, ...Array.from({ length: 24 }, (_, i) => i)])];
  for (let gap = cfg.min_gap_minutes; gap >= 0; gap -= 30) {
    const chosen: number[] = [];
    for (const h of ranked) {
      if (chosen.every((c) => Math.abs(c - h) * 60 >= gap)) chosen.push(h);
      if (chosen.length === count) return chosen.sort((a, b) => a - b).map((x) => hhmm(x));
    }
  }
  return ranked.slice(0, count).sort((a, b) => a - b).map((x) => hhmm(x));
}

export function daySlots(cfg: Config, db: Db, dayIso: string): Date[] {
  return slotTimes(cfg, db).map((t) => atLocal(dayIso, t, cfg.timezone));
}

/** Automatic posts made today (posts you asked for "right now" don't use up slots). */
export function autoPostsToday(cfg: Config, db: Db, now = new Date()) {
  const { start, end } = dayBounds(cfg.timezone, now);
  return db.videos.filter((v) => v.status === "posted" && !v.postNow && v.postedAt && new Date(v.postedAt) >= start && new Date(v.postedAt) < end);
}

export function lastPostAt(db: Db): Date | null {
  const times = db.videos.filter((v) => v.postedAt).map((v) => new Date(v.postedAt!).getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

/** Videos waiting to be posted, in posting order: your issue links first, then channel Shorts. */
export function readyQueue(db: Db, now = new Date()): Video[] {
  return db.videos
    .filter((v) => v.status === "queued" && !v.postNow && (!v.nextAttemptAt || new Date(v.nextAttemptAt) <= now))
    .sort((a, b) => b.priority - a.priority || a.addedAt.localeCompare(b.addedAt) || a.id - b.id);
}

export type Decision =
  | { kind: "post"; slot: Date }
  | { kind: "wait"; slot: Date; waitMs: number }
  | { kind: "none"; reason: string; next?: Date };

/**
 * Should an automatic post happen now?
 * - never more than reels_per_day automatic posts per local day
 * - the next unused slot of today must have arrived (late runs catch up, one post per run)
 * - at least min_gap_minutes since the previous post
 */
export function decide(cfg: Config, db: Db, opts: { maxWaitMs: number; now?: Date }): Decision {
  const now = opts.now ?? new Date();
  if (cfg.paused) return { kind: "none", reason: "paused in reelpilot.yml" };
  if (cfg.reels_per_day <= 0) return { kind: "none", reason: "reels_per_day is 0" };
  const today = DateTime.fromJSDate(now).setZone(cfg.timezone).toISODate()!;
  const slots = daySlots(cfg, db, today);
  const used = autoPostsToday(cfg, db, now).length;
  const tomorrowFirst = daySlots(cfg, db, DateTime.fromJSDate(now).setZone(cfg.timezone).plus({ days: 1 }).toISODate()!)[0];
  if (used >= slots.length) return { kind: "none", reason: `daily limit reached (${used}/${cfg.reels_per_day})`, next: tomorrowFirst };
  let slot = slots[used];
  const last = lastPostAt(db);
  const gapReady = last ? new Date(last.getTime() + cfg.min_gap_minutes * 60_000) : null;
  if (gapReady && gapReady > slot) slot = gapReady;
  const { end } = dayBounds(cfg.timezone, now);
  if (slot >= end) return { kind: "none", reason: "no time left today (minimum gap)", next: tomorrowFirst };
  if (slot <= now) return { kind: "post", slot };
  const waitMs = slot.getTime() - now.getTime();
  if (waitMs <= opts.maxWaitMs) return { kind: "wait", slot, waitMs };
  return { kind: "none", reason: "next posting time not reached", next: slot };
}

/** Upcoming posting times (today's remaining + next days), for STATUS.md. */
export function upcomingSlots(cfg: Config, db: Db, count: number, now = new Date()): Date[] {
  if (cfg.paused || cfg.reels_per_day <= 0) return [];
  const out: Date[] = [];
  const base = DateTime.fromJSDate(now).setZone(cfg.timezone);
  const used = autoPostsToday(cfg, db, now).length;
  for (let d = 0; d < 14 && out.length < count; d++) {
    const slots = daySlots(cfg, db, base.plus({ days: d }).toISODate()!);
    const remaining = d === 0 ? slots.slice(used).map((s) => (s < now ? now : s)) : slots;
    out.push(...remaining);
  }
  return out.slice(0, count);
}
