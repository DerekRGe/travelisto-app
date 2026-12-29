/**
 * Typical weather for a trip whose settings carry none (a trip made from the setup form): the days the 16-day forecast does not reach
 * yet say "Usually about 24° by day" instead of nothing.
 *
 * For each town the forecast is asked for (worker/weather.ts `weatherTowns`) that has no numbers in the settings' `climate`, the Worker
 * asks Open-Meteo's historical archive for the last ten whole years of daily highs, lows and rain, and keeps one typical day per date of
 * the trip's window (src/shared/climate.ts `typicalDays`). It is the trip's own data, in one `meta` row of the trip's database, and is
 * sent with the forecast (GET /api/weather). It is worked out once: again only for a town the plan adds or moves, or when the trip's
 * window changes. A few towns a run, so a trip with many places never asks for more than the free service allows in a minute; the
 * cron (every 5 minutes) carries on until every town has its days.
 */
import { type ClimateRow, type ClimateTable, monthDays, typicalDays } from "../src/shared/climate";
import { tripSettings } from "../src/shared/trip-settings";
import type { Env } from "./env";
import { tripToday } from "./fx";
import { log } from "./log";
import { fenced, isFenceRefusal } from "./plan/store";
import { isPreview } from "./preview";
import { tripData } from "./trip-context";
import type { WeatherTown } from "./weather";

const ARCHIVE_HOST = "archive-api.open-meteo.com";
const ARCHIVE_URL = `https://${ARCHIVE_HOST}/v1/archive`;
/** Whole years of history behind a typical day. */
export const CLIMATE_YEARS = 10;
/** Towns asked for in one run: ten years of three readings each is about 100 kB a town, and the service counts long ranges as many calls. */
export const CLIMATE_TOWNS_A_RUN = 3;
/** After a failed run, wait this long before the next (the cron ticks every 5 minutes). */
export const CLIMATE_RETRY_MS = 30 * 60_000;
const STORED_KEY = "weather_climate";
const FAILED_KEY = "weather_climate_failed_at";
const PLAN_VERSION = "(SELECT COALESCE(MAX(version), 0) FROM plan_versions)";

/**
 * What the `meta` row holds. `done`: the plan version and window every town was last settled for (`doneKey`); while it matches, a tick
 * reads this row and nothing else. `window`: the dates the days are for. Each town keeps the coordinates its days were worked out at.
 */
interface Stored {
  done: string | null;
  window: [string, string];
  towns: Record<string, { lat: number; lng: number; days: Record<string, ClimateRow> }>;
}

const windowOf = (): [string, string] => [tripSettings().dates.windowStart, tripSettings().dates.windowEnd];
const doneKey = (version: number) => `${version}|${windowOf().join("|")}`;

function parseStored(value: string | null | undefined): Stored | null {
  try {
    const s = value ? (JSON.parse(value) as Stored) : null;
    return s && Array.isArray(s.window) && s.towns && typeof s.towns === "object" ? s : null;
  } catch {
    return null;
  }
}

/** Every town the settings name has its own numbers there: nothing for the Worker to work out, and no reason to read the database. */
const settingsCoverAll = () => {
  const { weatherCities, climate } = tripSettings();
  return weatherCities.length > 0 && weatherCities.every((c) => !!climate?.[c.city]);
};

const stateQuery = (db: D1Database) =>
  db.prepare(`SELECT (SELECT value FROM meta WHERE key=?) AS stored, (SELECT value FROM meta WHERE key=?) AS failed, ${PLAN_VERSION} AS version`).bind(STORED_KEY, FAILED_KEY);
type State = { stored: string | null; failed: string | null; version: number };

/** The typical days to send with the forecast: the stored towns' days for the trip's current window, or nothing. */
export async function storedClimate(): Promise<ClimateTable | undefined> {
  if (settingsCoverAll()) return undefined;
  const row = await tripData().prepare("SELECT value FROM meta WHERE key=?").bind(STORED_KEY).first<{ value: string }>();
  const s = parseStored(row?.value);
  if (!s || s.window.join("|") !== windowOf().join("|")) return undefined;
  const table = Object.fromEntries(Object.entries(s.towns).map(([city, t]) => [city, t.days]));
  return Object.keys(table).length ? table : undefined;
}

/** Ten whole years of history for a few towns, as typical days for the dates wanted. One request; throws when the service refuses. */
async function fetchTypical(towns: readonly WeatherTown[], wanted: readonly string[], t: number): Promise<Record<string, ClimateRow>[]> {
  const lastYear = Number(tripToday(t).slice(0, 4)) - 1;
  const q = new URLSearchParams({
    latitude: towns.map((c) => c.lat).join(","),
    longitude: towns.map((c) => c.lng).join(","),
    start_date: `${lastYear - CLIMATE_YEARS + 1}-01-01`,
    end_date: `${lastYear}-12-31`,
    daily: "temperature_2m_max,temperature_2m_min,precipitation_sum",
    timezone: tripSettings().timeZone,
  });
  const res = await log.outbound(ARCHIVE_HOST, () => fetch(`${ARCHIVE_URL}?${q}`, { signal: AbortSignal.timeout(20_000) }), { target: "open_meteo" });
  if (!res.ok) throw new Error(`Open-Meteo archive ${res.status}`);
  const json: unknown = await res.json();
  // One object per town, in the order asked; a single town is answered as one object.
  const list = Array.isArray(json) ? json : [json];
  return towns.map((_, i) => {
    const d = (list[i] as { daily?: Record<string, unknown[]> } | undefined)?.daily;
    return typicalDays({ time: d?.time, hi: d?.temperature_2m_max, lo: d?.temperature_2m_min, rain: d?.precipitation_sum }, wanted);
  });
}

/**
 * One run: work out the typical days of up to `CLIMATE_TOWNS_A_RUN` towns that have none yet, and keep them. `townsOf` is the forecast's
 * own list for a plan version (null: the plan changed while it was read). Returns how many towns were worked out; never throws.
 */
export async function refreshClimate(env: Env, townsOf: (env: Env, version: number) => Promise<WeatherTown[] | null>, t = Date.now()): Promise<number> {
  // A preview shares the live database and must not write to it. After the trip nobody reads a typical day.
  if (isPreview(env) || settingsCoverAll() || tripToday(t) > tripSettings().dates.end) return 0;
  const db = tripData();
  const at = new Date(t).toISOString();
  const setMeta = (key: string, value: string) =>
    db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, at);
  try {
    const state = await stateQuery(db).first<State>();
    const version = Number(state?.version ?? 0);
    const stored = parseStored(state?.stored);
    if (stored?.done === doneKey(version)) return 0;
    if (t - (state?.failed ? Date.parse(state.failed) || 0 : 0) < CLIMATE_RETRY_MS) return 0;
    const towns = await townsOf(env, version);
    if (towns === null) return 0;
    const window = windowOf();
    const sameWindow = stored?.window.join("|") === window.join("|");
    // Kept: a town still in the plan, at the place its days were worked out for. A town the plan dropped goes.
    const kept: Stored["towns"] = {};
    const missing: WeatherTown[] = [];
    for (const town of towns) {
      if (tripSettings().climate?.[town.city]) continue;
      const had = sameWindow ? stored?.towns[town.city] : undefined;
      if (had && had.lat === town.lat && had.lng === town.lng) kept[town.city] = had;
      else missing.push(town);
    }
    const now = missing.slice(0, CLIMATE_TOWNS_A_RUN);
    const days = now.length ? await fetchTypical(now, monthDays(window[0], window[1]), t) : [];
    // A town the archive has too little for keeps an empty list: it is settled, not asked for again every run.
    now.forEach((town, i) => {
      kept[town.city] = { lat: town.lat, lng: town.lng, days: days[i] };
    });
    const next: Stored = { done: missing.length <= now.length ? doneKey(version) : null, window, towns: kept };
    // Only for the plan version the towns were read for: a publish in between leaves the row for the next run.
    await db.batch(fenced(db, `${PLAN_VERSION} = ?`, [version], [setMeta(STORED_KEY, JSON.stringify(next)), db.prepare("DELETE FROM meta WHERE key=?").bind(FAILED_KEY)]));
    return now.length;
  } catch (e) {
    if (isFenceRefusal(e)) return 0;
    log.warn("weather.climate_failed", undefined, { err: e });
    await setMeta(FAILED_KEY, at)
      .run()
      .catch(() => {});
    return 0;
  }
}
