/**
 * The Worker's half of the people conversion (worker/trip-db/people.ts): when a trip database says its person columns still hold
 * names, read the trip's roster from the shared database and hand it over. It runs the first time a trip is used after an upgrade and
 * never again for that trip; a trip with no rows needs it never (the object settles empty groups itself at open).
 *
 * Several requests can reach a pending trip at once: each one calls `peopleBackfill`, which is idempotent and runs in one
 * transaction inside the object, so the second finds nothing pending. The roster read here is the whole membership, including people who left.
 */
import { PEOPLE_PENDING, type RosterEntry } from "./people";
import { unwrap } from "./result";
import type { TripDbEnv, TripStub } from "./remote-d1";

export const isPeoplePending = (e: unknown) => e instanceof Error && e.message.includes(PEOPLE_PENDING);

/** Every account that was ever a member of the trip: its id, the display name trip data used for it, and its sign-in address. */
export async function loadRosterEntries(db: D1Database, tripId: string): Promise<RosterEntry[]> {
  const { results } = await db
    .prepare(`SELECT m.user_id AS id, m.display_name AS name, lower(u.email) AS email FROM trip_members m JOIN "user" u ON u.id=m.user_id WHERE m.trip_id=? ORDER BY m.created_at, m.display_name`)
    .bind(tripId)
    .all<RosterEntry>();
  return results;
}

export async function ensurePeople(env: TripDbEnv, tripId: string, stub: TripStub): Promise<void> {
  if (!env.DB) throw new Error(`${PEOPLE_PENDING}: this trip's people are not converted yet and no roster is reachable`);
  const roster = await loadRosterEntries(env.DB, tripId);
  unwrap(await stub.peopleBackfill(roster));
}
