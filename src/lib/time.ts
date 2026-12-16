import { DateTime, IANAZone } from "luxon";

export function isValidZone(tz: string): boolean {
  return IANAZone.isValidZone(tz);
}

export function nowIn(tz: string): DateTime {
  return DateTime.now().setZone(tz);
}

/** Start/end (as JS Dates, UTC instants) of the local calendar day containing `at`. */
export function localDayBounds(tz: string, at: Date = new Date()): { start: Date; end: Date; key: string } {
  const local = DateTime.fromJSDate(at).setZone(tz);
  const start = local.startOf("day");
  const end = start.plus({ days: 1 });
  return { start: start.toJSDate(), end: end.toJSDate(), key: start.toISODate() ?? "" };
}

/** Converts "HH:mm" on a given local day (yyyy-mm-dd) in `tz` to a UTC instant. */
export function localTimeToDate(dayIso: string, hhmm: string, tz: string): Date {
  const [h, m] = hhmm.split(":").map(Number);
  const dt = DateTime.fromISO(dayIso, { zone: tz }).set({ hour: h, minute: m, second: 0, millisecond: 0 });
  return dt.toJSDate();
}

export function localHour(at: Date, tz: string): number {
  return DateTime.fromJSDate(at).setZone(tz).hour;
}

export function localWeekday(at: Date, tz: string): number {
  return DateTime.fromJSDate(at).setZone(tz).weekday; // 1 = Monday … 7 = Sunday
}

export function formatLocal(at: Date | string | null | undefined, tz: string, fmt = "ccc d LLL, HH:mm"): string {
  if (!at) return "—";
  const d = typeof at === "string" ? new Date(at) : at;
  return DateTime.fromJSDate(d).setZone(tz).toFormat(fmt);
}

export function relative(at: Date | string | null | undefined): string {
  if (!at) return "never";
  const d = typeof at === "string" ? new Date(at) : at;
  return DateTime.fromJSDate(d).toRelative() ?? d.toISOString();
}

/** True if `at` is within the last `maxAgeMs` milliseconds. */
export function isRecent(at: Date | string | null | undefined, maxAgeMs: number): boolean {
  if (!at) return false;
  return Date.now() - new Date(at).getTime() < maxAgeMs;
}

export function hhmm(hour: number, minute = 0): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}
