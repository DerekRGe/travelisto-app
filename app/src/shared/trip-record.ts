/**
 * What may be stored as a trip in the shared index (the `trips` table): used by the Worker (worker/trips.ts) and by the
 * command-line tool that creates trips (scripts/trip-admin.ts), so both refuse the same records.
 */
import { parseTripSettings, type TripSettings } from "./trip-settings";

/** Lower case, no port, no trailing dot: how a hostname is stored and looked up. */
export const normalHostname = (h: string) => h.trim().toLowerCase().replace(/\.$/, "");

/**
 * A trip record as it may be stored: settings that pass the schema, a hostname in its normal form, an id that is safe
 * as a Durable Object name and an R2 prefix. Throws otherwise. Used by `upsertTrip` and by scripts/trip-admin.ts.
 */
export function checkTripRecord(trip: { id: string; hostname: string; settings: TripSettings | unknown }): { id: string; hostname: string; settings: TripSettings } {
  const settings = parseTripSettings(trip.settings);
  const host = normalHostname(trip.hostname);
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error("Invalid trip hostname");
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(trip.id)) throw new Error("Invalid trip id");
  return { id: trip.id, hostname: host, settings };
}
