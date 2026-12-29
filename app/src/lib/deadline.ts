/**
 * How a free-cancellation deadline reads (M10). Exact: "7 Nov, 18:00 trip time". Date only:
 * "7 Nov (no time given)", so nobody mistakes the end of the day for the real cutoff.
 *
 *   fmtCutoff(cancelDeadline(row.cancel, Date.now())!)
 */
import { locale, t } from "@/i18n";
import { fmtDate } from "@/lib/dates";
import { type CancelDeadline } from "@/shared/deadline";
import { tripSettings } from "@/shared/trip-settings";

/** "trip time", or the zone's short name ("GMT+11", "PST"). */
export function zoneLabel(tz: string, at?: string): string {
  if (tz === tripSettings().timeZone) return t.money.bookings.tripTime;
  try {
    const p = new Intl.DateTimeFormat(locale(), { timeZone: tz, timeZoneName: "short" }).formatToParts(at ? new Date(at) : new Date());
    return p.find((x) => x.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
}

/** The cutoff's time with its zone, "18:00 trip time" (exact deadlines only). */
export const cutoffTime = (d: CancelDeadline) => (d.exact && d.time && d.tz ? `${d.time} ${zoneLabel(d.tz, d.at)}` : undefined);

export function fmtCutoff(d: CancelDeadline): string {
  const time = cutoffTime(d);
  return time ? `${fmtDate(d.date)}, ${time}` : `${fmtDate(d.date)} ${t.money.bookings.noTimeGiven}`;
}
