/**
 * Typical weather for each trip town and day, for days the live forecast doesn't reach yet (it covers 16 days).
 * It is the trip's own data: the settings' `climate` (trip.json) holds, per town slug and "MM-DD", the average of
 * the 7 days around each date over ten years (Open-Meteo's historical archive is a good source), for every day of
 * the trip window (dates.windowStart to dates.windowEnd), so moving the dates inside the window needs no refetch.
 * `cold` is the coldest night in 10 (10th-percentile low), `warm` the warmest afternoon in 10 (90th-percentile
 * high), `rain` the share of days with at least 1 mm. Static: it never needs refreshing.
 *
 * A trip whose settings carry none (one made from the setup form) gets the same numbers worked out by the Worker for the towns of its
 * plan (worker/climate.ts, `typicalDays` below), kept in the trip's own database and sent with the forecast.
 */
import { tripSettings } from "./trip-settings";

export interface Climate {
  hi: number;
  lo: number;
  cold: number;
  warm: number;
  rain: number;
}

/** One typical day as it is stored and sent: [typical high, typical low, cold night, warm afternoon, rain days %]. */
export type ClimateRow = [number, number, number, number, number];
/** Town slug → "MM-DD" → typical day: the shape of the settings' `climate`, and of the numbers the Worker works out (worker/climate.ts). */
export type ClimateTable = Record<string, Record<string, ClimateRow>>;

/**
 * The typical day for a town on an ISO date, if the trip has one: from the trip's settings when they carry it (a trip imported with its
 * own numbers), else from `fetched`, the numbers the Worker worked out for the plan's towns and sends with the forecast (GET /api/weather).
 */
export const climateFor = (city: string, date: string, fetched?: ClimateTable): Climate | undefined => {
  const row = tripSettings().climate?.[city]?.[date.slice(5)] ?? fetched?.[city]?.[date.slice(5)];
  return row ? { hi: row[0], lo: row[1], cold: row[2], warm: row[3], rain: row[4] } : undefined;
};

/** Every "MM-DD" from one ISO date to another, both included (a window may cross New Year). */
export function monthDays(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(5, 10));
  return [...new Set(out)];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** The value a share `p` of the sorted list lies under, between neighbours when it falls between two. */
function percentile(sorted: number[], p: number): number {
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** Days of history a typical day needs before it is shown: under this (a place the archive barely covers) the day has none. */
export const MIN_CLIMATE_SAMPLES = 14;

/**
 * Typical days from years of daily history (Open-Meteo's archive: `time` as ISO dates, each day's high, low and rain in mm): for each
 * "MM-DD" wanted, every day within three days of that date in every year given. The typical high and low are their averages, the cold
 * night the low that one night in ten is under, the warm afternoon the high one in ten is over, and rain the share of days with 1 mm
 * or more. Whole numbers. A day missing a reading is left out of that reading only.
 */
export function typicalDays(daily: { time?: unknown[]; hi?: unknown[]; lo?: unknown[]; rain?: unknown[] }, wanted: readonly string[]): Record<string, ClimateRow> {
  const want = new Set(wanted);
  const seen = new Map<string, { hi: number[]; lo: number[]; rain: number[] }>();
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  (daily.time ?? []).forEach((iso, i) => {
    const t = typeof iso === "string" ? Date.parse(`${iso}T00:00:00Z`) : Number.NaN;
    if (!Number.isFinite(t)) return;
    const [hi, lo, rain] = [n(daily.hi?.[i]), n(daily.lo?.[i]), n(daily.rain?.[i])];
    for (let off = -3; off <= 3; off++) {
      const key = new Date(t + off * 86_400_000).toISOString().slice(5, 10);
      if (!want.has(key)) continue;
      const b = seen.get(key) ?? { hi: [], lo: [], rain: [] };
      if (hi != null) b.hi.push(hi);
      if (lo != null) b.lo.push(lo);
      if (rain != null) b.rain.push(rain);
      seen.set(key, b);
    }
  });
  const out: Record<string, ClimateRow> = {};
  for (const key of wanted) {
    const b = seen.get(key);
    if (!b || Math.min(b.hi.length, b.lo.length, b.rain.length) < MIN_CLIMATE_SAMPLES) continue;
    const his = [...b.hi].sort((x, y) => x - y);
    const los = [...b.lo].sort((x, y) => x - y);
    // `+ 0`: a rounded -0.4 is 0, never "-0".
    const r = (x: number) => Math.round(x) + 0;
    out[key] = [r(mean(his)), r(mean(los)), r(percentile(los, 0.1)), r(percentile(his, 0.9)), r((100 * b.rain.filter((mm) => mm >= 1).length) / b.rain.length)];
  }
  return out;
}
