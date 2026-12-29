/**
 * People in trip data (roadmap 2.2). Inside a trip's database a person is the account's id (`user.id`); the name people see is
 * read from the trip's roster (`trip_members` in the shared database, worker/accounts.ts), which the request loaded once.
 *
 * ONE pattern, at the API boundary: handlers store and compare ids, and the JSON they return carries display names, exactly the
 * shapes the app has always read. So a rename changes one row and every later answer shows it, and an app build cached on a phone
 * keeps working. The state payload also carries `people` (id -> name, role) for builds that want to resolve ids themselves.
 *
 * What an id can be besides an account of the roster:
 *  - a member who left (`left_at` set): still in the roster's `people`, rendered under the name they had;
 *  - a placeholder, `ghost:<name>`: made by the one-time conversion for a name that matched no member (worker/trip-db/people.ts).
 *    It renders as that name. An owner can fold it into a real member (`POST /api/trip/members/:id/claim`).
 */
import type { Role } from "../src/shared/api";
import { nameKey } from "../src/shared/name-key";
import { type NameLookup, nameText, type PersonField } from "../src/shared/plan/people";
import { type Roster, rosterNow } from "./accounts";
import { GHOST_PREFIX, isGhost } from "./trip-db/people";

export { GHOST_PREFIX, isGhost };

/**
 * An account id (`user.id`) or a placeholder (`ghost:<name>`): what a person column of trip data holds. A branded string, so a helper
 * that stores a person (a booking's reporter, an audit row's author) cannot be handed a display name or an address: the context's `user` (a
 * display name) is a plain string and fails the typecheck, while the context's `userId` and the resolvers below are branded. The ways to make one are
 * `resolvePerson` / `resolveMember`, the request's own `userId`, and `asPersonId` (for an id read out of the roster or the database).
 */
export type PersonId = string & { readonly __person: unique symbol };
export const asPersonId = (id: string): PersonId => id as PersonId;

/** What a stored person id shows as: the roster's name (also for someone who left), a placeholder's own name, else a neutral word. */
export function nameOf(id: string, roster: Roster = rosterNow()): string {
  const p = roster.people.get(id);
  if (p) return p.name;
  if (isGhost(id)) return id.slice(GHOST_PREFIX.length);
  return "Former member";
}

/** The id a caller meant by `idOrName`: an id of the roster (members and people who left), else a display name (an old app build queues names). */
export function resolvePerson(idOrName: string, roster: Roster = rosterNow()): PersonId | undefined {
  if (roster.people.has(idOrName)) return asPersonId(idOrName);
  // The exact name is one person (names are unique as written); a name that only matches by letter case is a person only when it matches one.
  const exact = [...roster.people.values()].filter((p) => p.name === idOrName.trim());
  if (exact.length === 1) return asPersonId(exact[0].id);
  const key = nameKey(idOrName);
  const hits = [...roster.people.values()].filter((p) => nameKey(p.name) === key);
  if (hits.length === 1) return asPersonId(hits[0].id);
  return isGhost(idOrName) ? asPersonId(idOrName) : undefined;
}


/** The sentinel a list of people may hold instead of people: "everyone the item is for" (a booking's `traveler_ids`). */
export const EVERYONE = "all";

/**
 * A list of people as the app has always written it ("Blair, Casey", "all") or as ids, resolved to ids. A name that is nobody on the
 * trip becomes a placeholder (`ghost:<name>`), exactly as the conversion does: free text stays free, and an owner can fold it into a
 * member later. The sentinel `all` stays as it is, wherever it appears. Empty = nobody named.
 */
export function resolvePeople(list: string | readonly string[] | null | undefined, roster: Roster = rosterNow()): string[] {
  const parts = (typeof list === "string" ? list.split(/\s*,\s*/) : (list ?? [])).map((s) => s.trim()).filter(Boolean);
  return [...new Set(parts.map((p) => (p.toLowerCase() === EVERYONE ? EVERYONE : (resolvePerson(p, roster) ?? `${GHOST_PREFIX}${p}`))))];
}

/** A stored list of people (a JSON array of ids and the `all` sentinel) as the names the app shows: "Blair, Casey" or "all". */
export function peopleNames(stored: string | readonly string[] | null | undefined, roster: Roster = rosterNow()): string | null {
  const ids = storedPeople(stored);
  return ids.length ? ids.map((id) => (id === EVERYONE ? EVERYONE : nameOf(id, roster))).join(", ") : null;
}

/** The ids of a stored list (JSON array text, or an array). Anything else is an empty list. */
export function storedPeople(stored: unknown): string[] {
  if (Array.isArray(stored)) return stored.map(String);
  if (typeof stored !== "string" || !stored.trim()) return [];
  try {
    const x = JSON.parse(stored);
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
}

/** A traveler's sign-in address -> their account id, for the address a forwarded booking email came from. Followers are not in it. */
export const travelerEmailIds = (roster: Roster = rosterNow()): Record<string, PersonId> =>
  Object.fromEntries(roster.members.filter((m) => m.role !== "follower").map((m) => [m.email, asPersonId(m.userId)]));

/** Everyone who may be named in a split or on a booking now: owners and travelers, in the roster's order. */
export const travelerIds = (roster: Roster = rosterNow()): PersonId[] => roster.members.filter((m) => m.role !== "follower").map((m) => asPersonId(m.userId));

/** Like `resolvePerson`, but only for someone on the trip now, and (with `travelersOnly`) not a follower: the people a split, a booking or an assignment may name. */
export function resolveMember(idOrName: string, opts: { travelersOnly?: boolean } = {}, roster: Roster = rosterNow()): PersonId | undefined {
  const id = resolvePerson(idOrName, roster);
  const m = id ? roster.byUser.get(id) : undefined;
  if (!m || (opts.travelersOnly && m.role === "follower")) return undefined;
  return asPersonId(m.userId);
}

/** The id of the member with this sign-in address (the notification and email paths know addresses), or undefined. */
export const idOfEmail = (email: string, roster: Roster = rosterNow()): PersonId | undefined => {
  const id = roster.byEmail.get(email.trim().toLowerCase())?.userId;
  return id ? asPersonId(id) : undefined;
};

/** The sign-in address of the person an id is (a notification is sent to it), or undefined for a placeholder. */
export const emailOfId = (id: string, roster: Roster = rosterNow()): string | undefined => roster.people.get(id)?.email;


/** The people payload of /api/state: every id trip data may hold, with the name to show and whether they are still on the trip. */
export function peopleMap(roster: Roster = rosterNow()): Record<string, { name: string; role: Role | "former"; left?: true }> {
  const out: Record<string, { name: string; role: Role | "former"; left?: true }> = {};
  for (const p of roster.people.values()) out[p.id] = p.left ? { name: p.name, role: "former", left: true } : { name: p.name, role: p.role === "follower" ? "family" : "traveler" };
  return out;
}

/**
 * A row as the app has always read it: each person-id column gives the person's display name under the old key
 * (named(row, { user_id: "user" }): `user` is the name), and the id stays where it was (`user_id`), so the app compares ids and shows
 * names. A null stays null. This is where stored ids turn into names.
 */
export function named<T extends Record<string, unknown>>(row: T, map: Record<string, string>, roster: Roster = rosterNow()): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const [idKey, nameField] of Object.entries(map)) {
    if (!(idKey in out)) continue;
    const id = out[idKey];
    // The id stays beside the name (`user_id` next to `user`): the app compares ids, so a rename never changes whose it is.
    out[nameField] = typeof id === "string" && id !== "" ? nameOfOrSentinel(id, roster) : id;
  }
  return out;
}
export const namedRows = <T extends Record<string, unknown>>(rows: readonly T[], map: Record<string, string>, roster: Roster = rosterNow()) => rows.map((r) => named(r, map, roster));
/** Ids written by the Worker for the automation (triage) are not people: they show as themselves. */
export const nameOfOrSentinel = (id: string, roster: Roster = rosterNow()) => (id === "triage" || id === "system" ? id : nameOf(id, roster));

// ---------- people in the plan (roadmap 3.11) ----------
// A plan field that names a person holds an account id (src/shared/plan/people.ts). Names are resolved HERE for the files the Worker serves
// (the followers' plan) and for the Worker's own reasoning, from the roster of the request, so a rename needs no republish.

/** What an id nobody knows is called, in a sentence the followers read. Never the raw id. */
export const UNKNOWN_PERSON = { en: "someone", "es-MX": "alguien" } as const;

/** The roster's name for an id (members and people who left); undefined for anyone else. A placeholder is handled by the plan helper. */
export const planLookup = (roster: Roster = rosterNow()): NameLookup => (id) => roster.people.get(id)?.name;

/** A plan field's value as the name text the app's name-based screens read (`all`, `Blair`, `Blair, Casey`): ids become names, a word stays a word. */
export const planNameText = (value: string | null | undefined, field: PersonField, roster: Roster = rosterNow(), unknown: string = UNKNOWN_PERSON.en): string =>
  nameText(value, field, planLookup(roster), unknown);
