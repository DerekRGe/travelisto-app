/**
 * When a proposal or group decision closes, in plain words (post-trip UX review U2). One rule everywhere (the card,
 * Home's strip, the final-week list):
 *   - inside the last 24 hours, a clock time in the reader's own time zone: "by 6 pm today", "by 9 am tomorrow";
 *   - a close at the end of a trip day (a dated-day proposal, or a `closes: YYYY-MM-DD`): "by the end of Fri 20 Nov
 *     (trip time)", never a converted clock time like "3 am";
 *   - anything else further out: the reader's date only, "by Fri 20 Nov".
 * `by` reads after "If nobody asks for changes …"; `at` reads after "Closes …".
 *   const w = closeWhen(st.rule.closesAt, now);  // { by: "by Fri 20 Nov", at: "on Fri 20 Nov" } | undefined
 */
import { locale, t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import { tripDayStart, tripToday as tripDateAt } from "@/shared/deadline";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface CloseWords {
  by: string;
  at: string;
  /** True inside the last 24 hours (the card says it in bold). */
  soon: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The reader's own date of an instant, YYYY-MM-DD. */
const localDate = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function closeWhen(closesAt: string | undefined, now: number): CloseWords | undefined {
  if (!closesAt) return undefined;
  const at = Date.parse(closesAt);
  if (Number.isNaN(at)) return undefined;
  const c = t.collab.close;
  const left = at - now;
  // A trip day ends at local midnight (23 or 25 hours long when the clocks change).
  const endsTripDay = tripDayStart(tripDateAt(at)) === at;
  if (endsTripDay) {
    // The day that ends at this instant, as the trip counts it.
    const last = at - 1;
    const isTripToday = tripDateAt(now) === tripDateAt(last);
    if (left > 0 && isTripToday) return { by: c.byEndToday, at: c.atEndToday, soon: true };
    const day = fmtDay(tripDateAt(last));
    return { by: c.byEnd(day), at: c.atEnd(day), soon: left > 0 && left < DAY };
  }
  if (left > 0 && left < DAY) {
    const d = new Date(at);
    const time = new Intl.DateTimeFormat(locale(), { hour: "numeric", ...(d.getMinutes() ? { minute: "2-digit" } : {}) }).format(d);
    const today = localDate(at) === localDate(now);
    return today ? { by: c.byToday(time), at: c.atToday(time), soon: true } : { by: c.byTomorrow(time), at: c.atTomorrow(time), soon: true };
  }
  const day = fmtDay(localDate(at));
  return { by: c.byDate(day), at: c.atDate(day), soon: false };
}
