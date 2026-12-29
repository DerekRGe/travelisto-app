/**
 * The trips index (migration 0049): which hostname is which trip, and each trip's settings.
 *
 * Settings are checked against the schema (src/shared/trip-settings.ts) on the way in (`upsertTrip`) and on the
 * way out (`tripByHostname`): a row that no longer parses is never served, and the trip answers 503 until it is
 * fixed. Parsed settings are kept in this isolate for a short time, so a request is not a D1 read; a changed row
 * shows up within `TRIP_TTL_MS` (and at once in the isolate that wrote it). An unknown hostname is remembered
 * for a few seconds too, so a flood of requests for names that are not trips is not a flood of D1 reads.
 *
 * A trip's theme (src/shared/theme.ts) is a JSON snapshot in the same row: a copy of a gallery entry (worker/themes.ts)
 * that the trip then owns. It is checked on the way in and on the way out like the settings, but a theme that no longer
 * parses does not take the trip down: the trip is served in the neutral theme and `trip.theme_invalid` is logged.
 *
 * Each trip's data lives in its own database (worker/trip-db/; `trips.id` names the Durable Object). This index stays
 * in the shared D1 and holds nothing but the hostname, the settings, the theme and which stored image is the trip's icon (roadmap 5.13).
 */
import { checkTripRecord, normalHostname } from "../src/shared/trip-record";
import { parseTheme, type Theme } from "../src/shared/theme";
import { TripIconSchema } from "../src/shared/trip-icon";
import { NEUTRAL_THEME } from "../src/shared/theme-presets";
import { parseTripSettings, type TripSettings } from "../src/shared/trip-settings";
import type { TripContext } from "./trip-context";
import type { Env } from "./env";
import { log } from "./log";

/** How long a trip's parsed settings are reused before the row is read again. */
export const TRIP_TTL_MS = 30_000;
/** How long "no such trip here" is remembered. */
export const UNKNOWN_TTL_MS = 5_000;

interface Row {
  id: string;
  hostname: string;
  settings: string;
  theme: string | null;
  life: "active" | "archived" | "deleting";
  archive_after_days: number | null;
  restored_at: string | null;
  counted_on?: string | null;
  icon?: string | null;
}
const COLS = "id, hostname, settings, theme, life, archive_after_days, restored_at, icon";
type Hit = { at: number; ttl: number; trip: TripContext | "invalid" | null };
const cache = new Map<string, Hit>();

/** Forget every remembered trip (tests, and anything that changes a row elsewhere). */
export const clearTripCache = () => cache.clear();

/** Lower case, no port, no trailing dot: how a hostname is stored and looked up. */

function contextOf(row: Row, origin: string): TripContext | "invalid" {
  try {
    return { id: row.id, hostname: row.hostname, origin, settings: parseTripSettings(JSON.parse(row.settings)), theme: themeOf(row), life: row.life === "archived" ? "archived" : "active", archiveAfterDays: row.archive_after_days, restoredAt: row.restored_at, storageCountedOn: row.counted_on ?? null, ...iconOf(row) };
  } catch (e) {
    log.error("trip.settings_invalid", e);
    return "invalid";
  }
}

/** The row's theme: the neutral default when it has none, and when what it has is no longer a valid theme. */
function themeOf(row: Row): Theme {
  if (row.theme === null || row.theme === undefined) return NEUTRAL_THEME;
  try {
    return parseTheme(JSON.parse(row.theme));
  } catch (e) {
    log.warn("trip.theme_invalid", {}, { err: e });
    return NEUTRAL_THEME;
  }
}

/** The row's icon (roadmap 5.13): none when it has none, and when what it has no longer parses (the seal tile is served then). */
function iconOf(row: Row): { icon?: TripContext["icon"] } {
  if (!row.icon) return {};
  try {
    const icon = TripIconSchema.parse(JSON.parse(row.icon));
    return { icon: { id: icon.id, source: icon.source } };
  } catch (e) {
    log.warn("trip.icon_invalid", {}, { err: e });
    return {};
  }
}

/**
 * The trip that answers on `hostname`, null when none does, "invalid" when its stored settings fail the schema.
 * Throws if the database can't be read (the caller answers 503).
 */
export async function tripByHostname(env: Env, hostname: string, origin = `https://${hostname}`, now = Date.now()): Promise<TripContext | "invalid" | null> {
  const host = normalHostname(hostname);
  const hit = cache.get(host);
  if (hit && now - hit.at < hit.ttl) return hit.trip === null || hit.trip === "invalid" ? hit.trip : { ...hit.trip, origin };
  const row = await env.DB.prepare(`SELECT ${COLS} FROM trips WHERE hostname=?`).bind(host).first<Row>();
  // A trip being deleted (its export is written, its data is going) answers like no trip at all.
  const trip = row && row.life !== "deleting" ? contextOf(row, `https://${host}`) : null;
  cache.set(host, { at: now, ttl: trip === null ? UNKNOWN_TTL_MS : TRIP_TTL_MS, trip });
  return trip === null || trip === "invalid" ? trip : { ...trip, origin };
}

/**
 * Every trip in the index that can be served, oldest first: what the cron tick walks. A row whose settings no longer
 * parse is logged (`trip.settings_invalid`) and left out, so one bad record never stops the other trips' ticks.
 */
export async function allTrips(env: Env): Promise<TripContext[]> {
  // With each trip, the day its storage was last counted (worker/usage.ts), so the tick's count needs no read of its own.
  const rows = (await env.DB.prepare(`SELECT t.id AS id, t.hostname AS hostname, t.settings AS settings, t.theme AS theme, t.life AS life, t.archive_after_days AS archive_after_days, t.restored_at AS restored_at, s.counted_on AS counted_on, t.icon AS icon FROM trips t LEFT JOIN trip_storage s ON s.trip_id=t.id WHERE t.life<>'deleting' ORDER BY t.created_at, t.id`).all<Row>()).results;
  return rows.map((r) => contextOf(r, `https://${r.hostname}`)).filter((t): t is TripContext => t !== "invalid");
}

/** Add or replace a trip. The settings are validated first; an invalid record is never written. */
export async function upsertTrip(env: Pick<Env, "DB">, trip: { id: string; hostname: string; settings: TripSettings | unknown; theme?: Theme | unknown }, now = new Date().toISOString()): Promise<void> {
  const { settings, hostname: host } = checkTripRecord(trip);
  // Leaving `theme` out keeps the trip's current one (a new trip starts with none: the neutral default is served).
  // Choosing one is `setTripTheme` (worker/themes.ts).
  const theme = trip.theme === undefined ? null : JSON.stringify(parseTheme(trip.theme));
  await env.DB.prepare(
    `INSERT INTO trips (id, hostname, settings, theme, created_at, updated_at) VALUES (?1, ?2, ?3, ?5, ?4, ?4)
     ON CONFLICT(id) DO UPDATE SET hostname=excluded.hostname, settings=excluded.settings, theme=COALESCE(excluded.theme, trips.theme), updated_at=excluded.updated_at`,
  )
    .bind(trip.id, host, JSON.stringify(settings), now, theme)
    .run();
  clearTripCache();
}
