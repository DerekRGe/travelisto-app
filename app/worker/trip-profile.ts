/**
 * The trip's profile (roadmap 5.5, src/shared/trip-profile.ts): what the group wants from the trip, as data the routine and its skills read.
 * Stored as JSON in the trip's own database, `meta` key `profile`; made by the setup form (worker/trip-create.ts) and changed by an owner.
 *
 *   GET /api/trip/profile          -> TripProfileResponse  (owners and travelers; `profile` is null for a trip made before 5.5)
 *   PUT /api/trip/profile {fields} -> TripProfileResponse  (an owner only; the whole profile, checked by TripProfileFieldsSchema)
 *
 * A change is audited in change_events (entity `profile`, the profile as it was before) with who made it, in the same batch.
 * The profile's text is the owner's own words: it is never logged.
 */
import { PROFILE_KEY, readProfile, storedProfile, TripProfileFieldsSchema, type TripProfile, type TripProfileResponse } from "../src/shared/trip-profile";
import { setupFieldErrors } from "../src/shared/trip-setup";
import { getMeta, metaStmt, now } from "./db";
import { DISCOVER_DIRTY, discoverLookedAt } from "./discovery";
import type { App } from "./env";
import { BodyTooLarge, err, readAtMost } from "./http";
import { bodyFence } from "./trip-life-guard";
import { log } from "./log";
import { noteWaitingWork, tripData } from "./trip-context";
import { type TripDbEnv, tripDb } from "./trip-db/remote-d1";

const noStore = { "cache-control": "no-store" } as const;
const MAX_BODY = 32 * 1024;

/** The trip's profile, or null when it has none (a trip made before 5.5) or it cannot be read. */
export async function loadProfile(db: D1Database): Promise<TripProfile | null> {
  return readProfile(await getMeta(db, PROFILE_KEY));
}

/**
 * Someone invited at setup has joined (roadmap 5.6a): the passports held under the name they were invited by become their account id's,
 * as every other person in trip data is. Audited like an owner's change, as made by the person who joined. Nothing changes when no
 * passport waits under that name, or when the account already has passports of its own (the owner's later edit stands).
 */
async function claimInvitedPassport(db: D1Database, invitedName: string, userId: string): Promise<boolean> {
  const before = await loadProfile(db);
  if (!before || before.passports.some((p) => p.person === userId)) return false;
  const key = invitedName.trim().toLowerCase();
  const i = before.passports.findIndex((p) => !p.person && p.name?.trim().toLowerCase() === key);
  if (i < 0) return false;
  const at = now();
  const next: TripProfile = { ...before, passports: before.passports.map((p, j) => (j === i ? { ...p, person: userId, name: null } : p)), updatedAt: at, updatedBy: userId };
  await db.batch([
    db.prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(at, userId, "profile", PROFILE_KEY, "change", JSON.stringify(before).slice(0, 2000)),
    metaStmt(db, PROFILE_KEY, storedProfile(next)),
  ]);
  return true;
}

/** After an invitation is accepted, from either way in (the trip's link, the portal): a side write, so a failure is logged and the membership stands. */
export async function passportOnJoin(env: TripDbEnv, tripId: string, invitedName: string, userId: string): Promise<void> {
  try {
    await claimInvitedPassport(tripDb(env, tripId), invitedName, userId);
  } catch (e) {
    log.error("db.write_failed", e, { part: "profile_passport" });
  }
}

export function registerProfileRoutes(app: App) {
  app.get("/trip/profile", async (c) => {
    const body: TripProfileResponse = { profile: await loadProfile(tripData()), canEdit: c.get("tripRole") === "owner", sources_looked_at: await discoverLookedAt(tripData()).catch(() => null) };
    return c.json(body, 200, noStore);
  });

  app.put("/trip/profile", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can change the trip's profile");
    if ((c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase() !== "application/json") return err(c, 415, "Content-Type must be application/json");
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(await readAtMost(c.req.raw.body, MAX_BODY)));
    } catch (e) {
      return e instanceof BodyTooLarge ? err(c, 413, "The profile is too large") : err(c, 400, "Invalid JSON body");
    }
    const shut = await bodyFence(c); // a body that took long to arrive: is the trip still open? (Q.17 R-a)
    if (shut) return shut;
    const parsed = TripProfileFieldsSchema.safeParse(json);
    if (!parsed.success) {
      log.info("trip.profile_refused", { reason: "invalid" }, { outcome: "rejected" });
      return c.json({ error: "The profile was not saved", code: "invalid", fields: setupFieldErrors(parsed.error) }, 400, noStore);
    }
    const db = tripData();
    const before = await loadProfile(db);
    const at = now();
    // The sites to search are kept when the body does not mention them: an app loaded before they existed saves the profile without the
    // key, and that is no decision about the list. Clearing it takes an explicit `sources: []`.
    const sourcesSent = typeof json === "object" && json !== null && Object.hasOwn(json, "sources");
    const next: TripProfile = { ...parsed.data, sources: sourcesSent ? parsed.data.sources : (before?.sources ?? []), version: 1, updatedAt: at, updatedBy: c.get("userId") };
    // A different list of sites to search is work for the routine (worker/discovery.ts): marked in the same batch, and the routine is woken.
    const sitesChanged = JSON.stringify(before?.sources ?? []) !== JSON.stringify(next.sources);
    await db.batch([
      db.prepare("INSERT INTO change_events (at,user_id,entity,entity_id,action,before) VALUES (?,?,?,?,?,?)").bind(at, c.get("userId"), "profile", PROFILE_KEY, before ? "change" : "create", before ? JSON.stringify(before).slice(0, 2000) : null),
      metaStmt(db, PROFILE_KEY, storedProfile(next)),
      ...(sitesChanged ? [metaStmt(db, DISCOVER_DIRTY, at)] : []),
    ]);
    if (sitesChanged && next.sources.length) noteWaitingWork();
    log.info("trip.profile_saved", { created: before === null });
    const out: TripProfileResponse = { profile: next, canEdit: true, sources_looked_at: await discoverLookedAt(db).catch(() => null) };
    return c.json(out, 200, noStore);
  });
}
