/**
 * Date helpers. All trip dates are ISO "YYYY-MM-DD" in the trip's time zone (TRIP_TZ);
 * we treat them as calendar dates (no time zone maths) to avoid off-by-one days.
 */
import { t } from "@/i18n";
import { tripToday as tripTodayAt } from "@/shared/deadline";
import { tripSettings } from "@/shared/trip-settings";


const parts = (iso: string) => iso.slice(0, 10).split("-").map(Number) as [number, number, number];
const utc = (iso: string) => {
  const [y, m, d] = parts(iso);
  return Date.UTC(y, m - 1, d);
};

/** Today's calendar date on the trip (TRIP_TZ). */
export function tripToday(): string {
  return tripTodayAt();
}
/** Whole days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}
export function addDays(iso: string, n: number): string {
  return new Date(utc(iso) + n * 86_400_000).toISOString().slice(0, 10);
}
export function dateRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}
/** "Sun 8 Nov" / "dom 8 nov" */
export function fmtDay(iso: string): string {
  const [y, m, d] = parts(iso);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return t.common.dates.day(t.common.dates.weekdays[wd], d, t.common.dates.months[m - 1]);
}
/** "8 Nov" or "8 Nov 2026" */
export function fmtDate(iso: string | undefined, withYear = false): string {
  if (!iso) return "";
  const [y, m, d] = parts(iso);
  return `${t.common.dates.date(d, t.common.dates.months[m - 1])}${withYear ? ` ${y}` : ""}`;
}
/** "4–13 Nov", "30 Oct – 2 Nov", or "4 Nov" when a == b. */
export function fmtRange(a: string, b: string): string {
  if (a === b) return fmtDate(a);
  const [, ma] = parts(a);
  const [, mb] = parts(b);
  return ma === mb ? `${parts(a)[2]}–${fmtDate(b)}` : `${fmtDate(a)} – ${fmtDate(b)}`;
}
export function weekday(iso: string): string {
  const [y, m, d] = parts(iso);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return t.common.dates.weekdays[wd];
}
/** "in 3 days" / "today" / "2 days ago" relative to today on the trip. */
export function relDays(iso: string, today = tripToday()): string {
  const n = daysBetween(today, iso);
  const w = t.common.dates;
  if (n === 0) return w.today;
  if (n === 1) return w.tomorrow;
  if (n === -1) return w.yesterday;
  return n > 0 ? w.inDays(n) : w.daysAgo(-n);
}
/** Short relative time for timestamps (comments, votes): "5m", "3h", "2d", or a date. */
export function timeAgo(isoTs: string): string {
  const s = (Date.now() - new Date(isoTs).getTime()) / 1000;
  const w = t.common.dates;
  if (s < 60) return w.justNow;
  if (s < 3600) return w.minutesAgo(Math.floor(s / 60));
  if (s < 86400) return w.hoursAgo(Math.floor(s / 3600));
  if (s < 86400 * 7) return w.shortDaysAgo(Math.floor(s / 86400));
  return fmtDate(isoTs.slice(0, 10));
}
/** Trip day number (1-based) for a date, from TRIP_START. */
export const dayNumber = (iso: string) => daysBetween(tripSettings().dates.start, iso) + 1;
