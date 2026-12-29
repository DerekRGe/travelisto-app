/**
 * Live weather forecasts (migration 0019) and GET /api/weather.
 *
 * The towns asked for (`weatherTowns`): the trip's settings name them (`weatherCities`) for a trip that was imported with them. A trip
 * made from the setup form has none there (issue 66), so its towns are the places of its published plan: each destination that is not
 * rejected, by the slug its days use in `city:`, with the coordinates its row already carries. The plan stays the one owner of where
 * the trip goes. A publish clears the old plan's upcoming forecasts, and the next read fetches for the new plan.
 *
 * The forecast reaches 16 days. For the days after that, the same towns get typical days worked out from the archive when the trip's
 * settings carry none (worker/climate.ts); they are sent with the forecast as `climate`.
 */
import { tripSettings } from "../src/shared/trip-settings";
import type { WeatherDay, WeatherForecast } from "../src/shared/weather";
import { refreshClimate, storedClimate } from "./climate";
import type { Row } from "./db";
import type { App, Env } from "./env";
import { tripToday } from "./fx";
import { isPreview } from "./preview";
import { log } from "./log";
import { forgetPublishedVersion, planFile } from "./plan/published";
import { fenced, isFenceRefusal } from "./plan/store";
import { tripData } from "./trip-context";

// Open-Meteo: free for non-commercial use, no key, forecasts 16 days ahead. One request covers every city.
const FORECAST_HOST = "api.open-meteo.com";
const FORECAST_URL = `https://${FORECAST_HOST}/v1/forecast`;
const DAILY = [
  "weather_code",
  "temperature_2m_max",
  "temperature_2m_min",
  "apparent_temperature_max",
  "apparent_temperature_min",
  "precipitation_probability_max",
  "precipitation_sum",
  "wind_speed_10m_max",
] as const;
export const WEATHER_REFRESH_MS = 6 * 3600_000;
/** After a failed fetch, wait this long before trying again (the cron ticks every 5 minutes). */
export const WEATHER_RETRY_MS = 30 * 60_000;
const FETCHED_KEY = "weather_fetched_at";
const ATTEMPTED_KEY = "weather_attempted_at";
const PLAN_VERSION = "(SELECT COALESCE(MAX(version), 0) FROM plan_versions)";

type Daily = Partial<Record<"time" | (typeof DAILY)[number], (number | string | null)[]>>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export type WeatherTown = { city: string; lat: number; lng: number };
/** One request asks for every town: more than this and the address gets long. A trip with more keeps the towns its days are in first. */
export const MAX_WEATHER_TOWNS = 40;

/**
 * The towns of a plan's content file (public/content/content.json shape), for a trip whose settings name none: destinations that are
 * not rejected and have coordinates, the ones a day is in first, by their slug (`dest-porto` → `porto`, as src/lib/items.ts `destSlug`).
 */
export function townsOfPlan(content: unknown): WeatherTown[] {
  const c = (content ?? {}) as { destinations?: unknown; days?: unknown };
  const inDays = new Set((Array.isArray(c.days) ? c.days : []).map((d) => (d as { city?: unknown } | null)?.city).filter((s): s is string => typeof s === "string"));
  const towns: WeatherTown[] = [];
  for (const row of Array.isArray(c.destinations) ? c.destinations : []) {
    const d = (row ?? {}) as { id?: unknown; status?: unknown; lat?: unknown; lng?: unknown };
    if (typeof d.id !== "string" || d.status === "rejected") continue;
    const [lat, lng] = [num(d.lat), num(d.lng)];
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    const city = d.id.replace(/^dest-/, "");
    if (city && !towns.some((t) => t.city === city)) towns.push({ city, lat, lng });
  }
  return [...towns.filter((t) => inDays.has(t.city)), ...towns.filter((t) => !inDays.has(t.city))].slice(0, MAX_WEATHER_TOWNS);
}

/** The towns to ask for, or null if the plan changed before its file was read. */
async function weatherTowns(env: Env, version: number): Promise<WeatherTown[] | null> {
  const named = tripSettings().weatherCities;
  if (named.length) return named;
  // Other work in the same cron tick may have read an older plan before the attempt started.
  forgetPublishedVersion();
  const res = await planFile(env, "http://localhost", "content");
  if (version === 0 && res.status === 404) return [];
  if (!res.ok) throw new Error(`Weather plan read failed: ${res.status}`);
  if (Number(res.headers.get("x-plan-version")) !== version) return null;
  return townsOfPlan(await res.json());
}

/** Open-Meteo's answer (one object per town, in the order asked) as rows for the trip's days. */
export function parseForecast(json: unknown, towns: readonly WeatherTown[] = tripSettings().weatherCities): WeatherDay[] {
  const list = Array.isArray(json) ? json : [json];
  const out: WeatherDay[] = [];
  towns.forEach(({ city }, i) => {
    const d = (list[i] as { daily?: Daily } | undefined)?.daily;
    (d?.time ?? []).forEach((date, k) => {
      if (typeof date !== "string" || date < tripSettings().dates.start || date > tripSettings().dates.end) return;
      const at = (f: (typeof DAILY)[number]) => num(d?.[f]?.[k]);
      const code = at("weather_code");
      const rain = at("precipitation_probability_max");
      // The far end of the 16 days can come back partly empty: skip it rather than blank a stored day.
      if (code == null && at("temperature_2m_max") == null && at("temperature_2m_min") == null) return;
      out.push({
        city,
        date,
        code: code == null ? null : Math.round(code),
        t_max: at("temperature_2m_max"),
        t_min: at("temperature_2m_min"),
        feels_max: at("apparent_temperature_max"),
        feels_min: at("apparent_temperature_min"),
        rain_chance: rain == null ? null : Math.round(rain),
        rain_mm: at("precipitation_sum"),
        wind_max: at("wind_speed_10m_max"),
      });
    });
  });
  return out;
}

type RefreshTimes = { fetched: string | null; attempted: string | null };
const refreshTimes = (db: D1Database) =>
  db.prepare("SELECT (SELECT value FROM meta WHERE key=?) AS fetched, (SELECT value FROM meta WHERE key=?) AS attempted").bind(FETCHED_KEY, ATTEMPTED_KEY);
const timeOf = (value: string | null | undefined) => (value ? Date.parse(value) || 0 : 0);
const setMeta = (db: D1Database, key: string, at: string) =>
  db.prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, at, at);

/**
 * Whether a refresh is due: never after the trip, at most every 6 hours once one has worked, and no
 * sooner than 30 minutes after the last attempt (so a failing API isn't asked every cron tick).
 */
function refreshDue(times: RefreshTimes | null | undefined, t: number): boolean {
  return tripToday(t) <= tripSettings().dates.end && t - timeOf(times?.fetched) >= WEATHER_REFRESH_MS && t - timeOf(times?.attempted) >= WEATHER_RETRY_MS;
}
export const weatherDue = async (t = Date.now()) => refreshDue(await refreshTimes(tripData()).first<RefreshTimes>(), t);

/**
 * For the publish batch. Keep past forecasts. For plan-derived towns, discard upcoming forecasts that may describe places or
 * coordinates the plan no longer uses. Clear both marks so the next read or tick can fetch immediately.
 */
export function invalidateWeatherForPublish(db: D1Database, now: string): D1PreparedStatement[] {
  const statements = [db.prepare("DELETE FROM meta WHERE key IN (?, ?)").bind(FETCHED_KEY, ATTEMPTED_KEY)];
  if (!tripSettings().weatherCities.length) statements.push(db.prepare("DELETE FROM weather_forecasts WHERE date>=?").bind(tripToday(Date.parse(now))));
  return statements;
}

async function fetchForecast(towns: readonly WeatherTown[]): Promise<WeatherDay[]> {
  if (!towns.length) return [];
  const q = new URLSearchParams({
    latitude: towns.map((c) => c.lat).join(","),
    longitude: towns.map((c) => c.lng).join(","),
    daily: DAILY.join(","),
    timezone: tripSettings().timeZone,
    forecast_days: "16",
  });
  const res = await log.outbound(FORECAST_HOST, () => fetch(`${FORECAST_URL}?${q}`, { signal: AbortSignal.timeout(8000) }), { target: "open_meteo" });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  return parseForecast(await res.json(), towns);
}

/** Fetch every city's forecast and store the trip's days. Returns how many rows were stored; never throws. */
export async function refreshWeather(env: Env, t = Date.now()): Promise<number> {
  // A preview shares the live database and must not write to it, not even this cache.
  if (isPreview(env)) return 0;
  const at = new Date(t).toISOString();
  try {
    const db = tripData();
    // Record the attempt against the version current at that instant. Read failures still use the retry interval.
    const [, plan] = await db.batch<{ version: number }>([setMeta(db, ATTEMPTED_KEY, at), db.prepare(`SELECT ${PLAN_VERSION} AS version`)]);
    const version = plan.results[0].version;
    const towns = await weatherTowns(env, version);
    if (towns === null) return 0;
    const rows = await fetchForecast(towns);
    const upsert = db.prepare(
      `INSERT INTO weather_forecasts (city,date,code,t_max,t_min,feels_max,feels_min,rain_chance,rain_mm,wind_max,fetched_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(city,date) DO UPDATE SET code=excluded.code, t_max=excluded.t_max, t_min=excluded.t_min,
         feels_max=excluded.feels_max, feels_min=excluded.feels_min, rain_chance=excluded.rain_chance,
         rain_mm=excluded.rain_mm, wind_max=excluded.wind_max, fetched_at=excluded.fetched_at`,
    );
    // The version check and writes share a transaction, including when no towns or forecast rows were returned.
    await db.batch(fenced(db, `${PLAN_VERSION} = ?`, [version], [
      ...rows.map((r) => upsert.bind(r.city, r.date, r.code, r.t_max, r.t_min, r.feels_max, r.feels_min, r.rain_chance, r.rain_mm, r.wind_max, at)),
      setMeta(db, FETCHED_KEY, at),
    ]));
    return rows.length;
  } catch (e) {
    if (!isFenceRefusal(e)) log.warn("weather.refresh_failed", undefined, { err: e });
    return 0;
  }
}

/** Cron (every 5 minutes): refresh when due, then the typical days of any town still without them (worker/climate.ts). */
export async function weatherCron(env: Env): Promise<number> {
  try {
    const stored = (await weatherDue()) ? await refreshWeather(env) : 0;
    await refreshClimate(env, weatherTowns);
    return stored;
  } catch (e) {
    log.warn("db.read_degraded", { part: "weather" }, { err: e });
    return 0;
  }
}

const dayOut = (r: Row): WeatherDay => ({
  city: String(r.city),
  date: String(r.date),
  code: num(r.code),
  t_max: num(r.t_max),
  t_min: num(r.t_min),
  feels_max: num(r.feels_max),
  feels_min: num(r.feels_min),
  rain_chance: num(r.rain_chance),
  rain_mm: num(r.rain_mm),
  wind_max: num(r.wind_max),
});

async function readWeather() {
  const db = tripData();
  const [times, rows] = await db.batch([refreshTimes(db), db.prepare("SELECT * FROM weather_forecasts ORDER BY date, city")]);
  return { times: times.results[0] as RefreshTimes, rows: rows.results as Row[] };
}

export function registerWeatherRoutes(app: App) {
  // Everyone signed in, family included: it's the public plan's weather.
  app.get("/weather", async (c) => {
    try {
      const t = Date.now();
      let { times, rows } = await readWeather();
      // Wait for the first forecast of a plan even if its past days still have rows. Refresh stale forecasts behind the response.
      if (refreshDue(times, t)) {
        if (rows.length === 0 || (!times.fetched && !tripSettings().weatherCities.length)) {
          await refreshWeather(c.env, t);
          ({ times, rows } = await readWeather());
        } else c.executionCtx.waitUntil(refreshWeather(c.env, t));
      }
      // Typical days for the dates the forecast does not reach: what is stored now. A town still without them is worked out behind
      // the response (and by the cron), so the answer never waits on ten years of history.
      const climate = await storedClimate();
      c.executionCtx.waitUntil(refreshClimate(c.env, weatherTowns, t));
      const body: WeatherForecast = { fetched_at: times.fetched, days: rows.map(dayOut), ...(climate ? { climate } : {}) };
      return c.json(body);
    } catch (e) {
      log.warn("db.read_degraded", { part: "weather" }, { err: e });
      return c.json({ fetched_at: null, days: [] } satisfies WeatherForecast);
    }
  });
}
