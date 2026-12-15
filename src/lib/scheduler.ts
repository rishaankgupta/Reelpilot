import { DateTime } from "luxon";
import { db } from "./db";
import { logEvent } from "./log";
import { getMeta } from "./meta";
import { getSettings, type Settings } from "./settings";
import { hhmm, localDayBounds, localTimeToDate } from "./time";

/**
 * Generic starting point for Reels posting hours (local time), best first.
 * Replaced by the Timing agent once your own posts have data.
 */
export const DEFAULT_BEST_HOURS = [19, 12, 9, 21, 17, 15, 11, 20, 13, 8, 18, 22, 10, 14, 16, 7, 23, 6];

export type BestHours = { hours: number[]; source: string; updatedAt: string | null };

export async function getBestHours(): Promise<BestHours> {
  const stored = await getMeta<BestHours | null>("best_hours", null);
  if (stored && Array.isArray(stored.hours) && stored.hours.length >= 3) return stored;
  return { hours: DEFAULT_BEST_HOURS, source: "default prior (no data yet)", updatedAt: null };
}

/** Picks `count` posting times ("HH:mm") for one day, respecting the minimum gap. */
export function pickSlots(settings: Settings, bestHours: number[], count: number): string[] {
  if (count <= 0) return [];
  if (settings.slotMode === "manual") return [...settings.manualSlots].sort().slice(0, count);
  const ranked = [...new Set([...bestHours, ...DEFAULT_BEST_HOURS, ...Array.from({ length: 24 }, (_, i) => i)])];
  let gap = settings.minGapMinutes;
  while (gap >= 0) {
    const chosen: number[] = [];
    for (const h of ranked) {
      if (chosen.every((c) => Math.abs(c - h) * 60 >= gap)) chosen.push(h);
      if (chosen.length === count) break;
    }
    if (chosen.length === count) return chosen.sort((a, b) => a - b).map((h) => hhmm(h));
    gap -= 30; // too many posts for the gap: relax it
  }
  return ranked.slice(0, count).sort((a, b) => a - b).map((h) => hhmm(h));
}

/** Posting slots for a local day as UTC instants. */
export function slotsForDay(settings: Settings, bestHours: number[], dayIso: string): Date[] {
  return pickSlots(settings, bestHours, settings.dailyLimit).map((t) => localTimeToDate(dayIso, t, settings.timezone));
}

/**
 * Assigns queued videos to free slots for today and the next two days.
 * - never more than `dailyLimit` per local day (published + planned)
 * - keeps `minGapMinutes` away from anything already planned
 * - manual times set by you are never moved
 */
export async function planSchedule(): Promise<{ assigned: number; requeued: number }> {
  const settings = await getSettings();
  const best = await getBestHours();
  const sql = await db();
  // One planner at a time (dashboard, Vercel cron and the worker can all trigger planning).
  const result = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(7240018)`;

    // Missed slots (worker was down, download kept failing...): put back in the queue.
    const missed = await tx`
      update videos set status = 'queued', scheduled_for = null, updated_at = now()
      where status = 'scheduled' and manual_time = false and scheduled_for < now() - interval '3 hours'
      returning id
    `;
    const missedReady = await tx`
      update videos set scheduled_for = null, updated_at = now()
      where status = 'ready' and manual_time = false and scheduled_for < now() - interval '6 hours'
      returning id
    `;
    const requeued = missed.length + missedReady.length;
    if (settings.paused || settings.dailyLimit === 0) return { assigned: 0, requeued };

    const tz = settings.timezone;
    const gapMs = settings.minGapMinutes * 60_000;
    const leadMs = 10 * 60_000;
    let assigned = 0;

    // Ready items without a time (rescheduled after a miss) go first, then queued by priority.
    const candidates = await tx<{ id: number; status: string }[]>`
      select id, status from videos
      where (status = 'queued' or (status = 'ready' and scheduled_for is null))
        and (next_attempt_at is null or next_attempt_at <= now())
      order by (status = 'ready') desc, priority desc, created_at asc
      limit 200
    `;
    if (!candidates.length) return { assigned: 0, requeued };

    const today = DateTime.now().setZone(tz).startOf("day");
    for (let d = 0; d < 3 && candidates.length; d++) {
      const dayIso = today.plus({ days: d }).toISODate()!;
      const { start, end } = localDayBounds(tz, today.plus({ days: d, hours: 12 }).toJSDate());
      const taken = await tx<{ t: Date }[]>`
        select coalesce(published_at, scheduled_for) as t from videos
        where (status in ('scheduled','preparing','ready','publishing') and scheduled_for >= ${start} and scheduled_for < ${end})
           or (status = 'published' and published_at >= ${start} and published_at < ${end})
      `;
      let remaining = settings.dailyLimit - taken.length;
      if (remaining <= 0) continue;
      const times = taken.map((r) => new Date(r.t).getTime());
      for (const slot of slotsForDay(settings, best.hours, dayIso)) {
        if (remaining <= 0 || !candidates.length) break;
        const ts = slot.getTime();
        if (ts < Date.now() + leadMs) continue;
        if (times.some((t) => Math.abs(t - ts) < gapMs)) continue;
        const next = candidates.shift()!;
        const updated = await tx`
          update videos set scheduled_for = ${slot}, manual_time = false,
            status = case when status = 'queued' then 'scheduled' else status end, updated_at = now()
          where id = ${next.id} and (status = 'queued' or (status = 'ready' and scheduled_for is null))
          returning id
        `;
        if (updated.length) {
          times.push(ts);
          remaining--;
          assigned++;
        }
      }
    }
    return { assigned, requeued };
  });
  if (result.assigned) await logEvent("info", "scheduler", `Planned ${result.assigned} reel(s) into upcoming slots`);
  return result;
}

/** Published (or in-flight) count for the current local day, used as a hard cap at publish time. */
export async function postsToday(settings: Settings): Promise<number> {
  const sql = await db();
  const { start, end } = localDayBounds(settings.timezone);
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from videos
    where (status = 'published' and published_at >= ${start} and published_at < ${end})
       or status = 'publishing'
  `;
  return n;
}
