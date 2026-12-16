import { DateTime } from "luxon";

export function localDay(tz: string, at: Date = new Date()): string {
  return DateTime.fromJSDate(at).setZone(tz).toISODate() ?? "";
}

export function dayBounds(tz: string, at: Date = new Date()) {
  const start = DateTime.fromJSDate(at).setZone(tz).startOf("day");
  return { start: start.toJSDate(), end: start.plus({ days: 1 }).toJSDate(), key: start.toISODate() ?? "" };
}

/** "HH:mm" on a local day (yyyy-mm-dd) in `tz`, as a UTC instant. */
export function atLocal(dayIso: string, hhmm: string, tz: string): Date {
  const [h, m] = hhmm.split(":").map(Number);
  return DateTime.fromISO(dayIso, { zone: tz }).set({ hour: h, minute: m, second: 0, millisecond: 0 }).toJSDate();
}

export function localHour(at: Date | string, tz: string): number {
  return DateTime.fromJSDate(new Date(at)).setZone(tz).hour;
}

export function fmtLocal(at: Date | string | undefined | null, tz: string, fmt = "ccc d LLL, HH:mm"): string {
  if (!at) return "—";
  return DateTime.fromJSDate(new Date(at)).setZone(tz).toFormat(fmt);
}

export function hhmm(hour: number, minute = 0) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function hoursAgo(at: string | undefined | null): number {
  return at ? (Date.now() - new Date(at).getTime()) / 3_600_000 : Infinity;
}
