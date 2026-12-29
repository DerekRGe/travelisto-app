/**
 * How long a visit usually takes: the free-text `duration` column of data/experiences.csv, data/shopping.csv and
 * data/restaurants.csv ("45m", "1.5h", "2h", "1-2h", "half day") as minutes, for the "How long" choice when a stop is
 * added or retimed ("Recommended: 2 h"). Undefined when the text doesn't say a length we can trust.
 *
 *   durationMinutes("1.5h")          // 90
 *   durationMinutes("1-2h")          // 90  (a range: its middle, to 15 minutes)
 *   durationMinutes("1h15")          // 75
 *   durationMinutes("~4h + transfers") // 240
 *   durationMinutes("~1h each way")  // undefined (a journey, not a visit)
 *   addMinutes("13:30", 90)          // "15:00"
 */

const HALF_DAY = 240;
const FULL_DAY = 480;

/** One amount with its unit: "1.5h", "1h15", "75m", "45 min", "2 hours". */
function amount(n: string, unit: string, rest?: string): number | undefined {
  const x = Number(n);
  if (!Number.isFinite(x)) return undefined;
  if (/^m/i.test(unit)) return x;
  const extra = rest ? Number(rest) : 0;
  return x * 60 + (Number.isFinite(extra) ? extra : 0);
}

export function durationMinutes(text?: string | null): number | undefined {
  if (!text) return undefined;
  // The first clause is the visit ("~2h raft; 4-5h day", "3h (with lunch)").
  // "1½ h" is 1.5 h; "… including the ride" describes the visit, not a journey.
  const s = text
    .toLowerCase()
    .split(/[;,(]/)[0]
    .replace(/(\d)\s*½/g, "$1.5")
    .replace(/½/g, "0.5")
    .replace(/\s+including\b.*$/, "")
    .trim();
  if (!s || /each way|one way|\bdrive\b|\bride\b/.test(s)) return undefined;
  if (/\bfull[ -]day\b|\ball day\b/.test(s)) return FULL_DAY;
  if (/\bhalf[ -]day\b/.test(s)) return HALF_DAY;
  // "1-2h", "1.5-2h", "2.5-3h", "45-60 min": both ends in the unit at the end.
  const range = s.match(/(\d+(?:\.\d+)?)\s*(h|m)?\s*[-–to]+\s*(\d+(?:\.\d+)?)\s*(h(?:ours?|rs?)?|m(?:in(?:utes?)?)?)\b/);
  if (range) {
    const unit = range[4];
    const a = amount(range[1], range[2] ?? unit);
    const b = amount(range[3], unit);
    if (a !== undefined && b !== undefined && b >= a) return Math.round((a + b) / 2 / 15) * 15;
  }
  // "1h15", "1.5h", "75m", "45 min", "2 hours", "up to 10h".
  const one = s.match(/(\d+(?:\.\d+)?)\s*(h(?:ours?|rs?)?|m(?:in(?:utes?)?)?)(?:\s*(\d{1,2})\b)?/);
  if (one) {
    const m = amount(one[1], one[2], /^h/.test(one[2]) ? one[3] : undefined);
    if (m !== undefined && m > 0 && m <= 16 * 60) return Math.round(m);
  }
  return undefined;
}

/** "HH:MM" plus minutes, kept inside the day (23:55 at most). */
export function addMinutes(time: string, minutes: number): string | undefined {
  const m = time.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return undefined;
  const at = Math.min(23 * 60 + 55, Number(m[1]) * 60 + Number(m[2]) + minutes);
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
}

/** Minutes between two "HH:MM" times (negative when `end` is earlier); undefined unless both are clock times. */
export function minutesBetween(start?: string, end?: string): number | undefined {
  const a = start?.match(/^(\d{1,2}):(\d{2})$/);
  const b = end?.match(/^(\d{1,2}):(\d{2})$/);
  if (!a || !b) return undefined;
  return Number(b[1]) * 60 + Number(b[2]) - (Number(a[1]) * 60 + Number(a[2]));
}
