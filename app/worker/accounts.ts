/**
 * Accounts, trip membership, invitations and grants: the shared-database side of "who is allowed" (architecture §5).
 * Better Auth owns the `user` and `session` tables; everything about WHAT a person may do lives in the tables of
 * migration 0053: `trip_members`, `invitations`, `account_grants`. The Worker's own code reads only these (and `user`
 * for the address), so the sign-in library can be replaced without touching trips.
 *
 * Every function takes `env.DB` (the shared database), never a trip's own database.
 */
import type { Role } from "../src/shared/api";
import { isLang, type Lang } from "../src/shared/languages";
import { nameKey } from "../src/shared/name-key";
import type { Env } from "./env";
import { currentTripId, forgetLoaded, loadedValue, loadOnce } from "./trip-context";

export const TRIP_ROLES = ["owner", "traveler", "follower"] as const;
export type TripRole = (typeof TRIP_ROLES)[number];
export const GRANTS = ["trips.create", "platform.admin"] as const;
export type Grant = (typeof GRANTS)[number];
/** An invitation works for this long. */
export const INVITATION_DAYS = 7;

/** Owner and traveler have today's traveler powers; a follower has today's "family" role (the view with the hidden fields). */
export const appRole = (r: TripRole): Role => (r === "follower" ? "family" : "traveler");

export const normalizeEmail = (s: string) => s.trim().toLowerCase();
const nowIso = (t = Date.now()) => new Date(t).toISOString();

// ---------- tokens ----------
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
/** 256 random bits: the part of an invitation link that is the secret. */
export const newInvitationToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
/** What is stored: the token itself is only ever in the emailed link. */
export async function hashToken(token: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Hashes an address for a counter key, so the limiter's table never holds the address of someone who is not a user. */
export const hashEmail = (email: string) => hashToken(`email:${normalizeEmail(email)}`);

// ---------- users ----------
export interface UserRow {
  id: string;
  email: string;
  name: string;
}
export const userByEmail = (env: Pick<Env, "DB">, email: string) => env.DB.prepare('SELECT id, email, name FROM "user" WHERE email=?').bind(normalizeEmail(email)).first<UserRow>();
/** The account for this address unless a platform admin turned it off: one statement (worker/auth.ts, the local-development identities). */
export const userOnByEmail = (env: Pick<Env, "DB">, email: string) =>
  env.DB.prepare('SELECT id, email, name FROM "user" u WHERE email=? AND NOT EXISTS (SELECT 1 FROM account_disabled d WHERE d.user_id=u.id)').bind(normalizeEmail(email)).first<UserRow>();

// ---------- the account's own settings ----------
/** The language the person chose for their account (the portal's language buttons), or null before they chose one. */
export async function accountLang(env: Pick<Env, "DB">, userId: string): Promise<Lang | null> {
  const row = await env.DB.prepare("SELECT lang FROM account_prefs WHERE user_id=?").bind(userId).first<{ lang: string }>();
  return row && isLang(row.lang) ? row.lang : null;
}
export const saveAccountLang = (env: Pick<Env, "DB">, userId: string, lang: Lang) =>
  env.DB.prepare("INSERT INTO account_prefs (user_id,lang,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET lang=excluded.lang, updated_at=excluded.updated_at").bind(userId, lang, nowIso()).run();

// ---------- the trip's roster ----------
export interface Member {
  userId: string;
  email: string;
  /** The name trip data stores for this person. */
  name: string;
  role: TripRole;
  /** Display name of whoever added them, if that person is still a member. */
  addedBy: string | null;
}
/** Everyone trip data may name: the members, and the people who left (their last display name stays here). */
export interface Person {
  id: string;
  name: string;
  email: string;
  role: TripRole;
  left: boolean;
}
export interface Roster {
  /** Who is on the trip NOW (not removed), in a stable order: when they joined, then name. Group sizes and who may be named read this. */
  members: readonly Member[];
  byUser: ReadonlyMap<string, Member>;
  byEmail: ReadonlyMap<string, Member>;
  /** Members and people who left, by id: names for history (worker/people.ts). */
  people: ReadonlyMap<string, Person>;
}

export async function loadRoster(env: Pick<Env, "DB">, tripId: string): Promise<Roster> {
  const { results } = await env.DB.prepare(
    `SELECT m.user_id AS userId, u.email AS email, m.display_name AS name, m.role AS role, m.added_by AS addedByUser, m.left_at AS leftAt
       FROM trip_members m JOIN "user" u ON u.id = m.user_id WHERE m.trip_id = ? ORDER BY m.created_at, m.display_name`,
  )
    .bind(tripId)
    .all<{ userId: string; email: string; name: string; role: TripRole; addedByUser: string | null; leftAt: string | null }>();
  const nameOf = new Map(results.map((r) => [r.userId, r.name]));
  const members: Member[] = results.filter((r) => !r.leftAt).map((r) => ({ userId: r.userId, email: r.email.toLowerCase(), name: r.name, role: r.role, addedBy: r.addedByUser ? (nameOf.get(r.addedByUser) ?? null) : null }));
  const people = new Map<string, Person>(results.map((r) => [r.userId, { id: r.userId, name: r.name, email: r.email.toLowerCase(), role: r.role, left: Boolean(r.leftAt) }]));
  return { members, byUser: new Map(members.map((m) => [m.userId, m])), byEmail: new Map(members.map((m) => [m.email, m])), people };
}

const ROSTER = "roster";
/** The current trip's members, read once per request, cron tick or email (never kept longer). */
export const ensureRoster = (env: Pick<Env, "DB">): Promise<Roster> => {
  const id = currentTripId();
  if (!id) throw new Error("No trip is in scope: the roster is read inside a request, tick or email for one trip.");
  return loadOnce(ROSTER, () => loadRoster(env, id));
};
/** Forget this scope's roster after it changed it (an invitation accepted, a member removed). */
export const forgetRoster = () => forgetLoaded(ROSTER);
/** The roster `ensureRoster` loaded in this scope. Throws if nothing loaded it: every entry point does (worker/index.ts, the harness). */
export function rosterNow(): Roster {
  const r = loadedValue<Roster>(ROSTER);
  if (!r) throw new Error("The trip's members are not loaded in this scope: await ensureRoster(env) first (worker/accounts.ts).");
  return r;
}

// ---------- invitations ----------
export interface InvitationRow {
  id: string;
  trip_id: string;
  email: string;
  role: TripRole;
  display_name: string;
  invited_by: string | null;
  token_hash: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}
const PENDING = "accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?";
/** `revoked_at` of an invitation still being made: it counts as ended everywhere until `createInvitation` opens it, and stays so if that never happens. */
const HELD = "held";

/** Is there an invitation waiting for this address, to any trip? (The rule an account's creation rests on.) */
export async function hasPendingInvitation(env: Pick<Env, "DB">, email: string, t = Date.now()): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM invitations WHERE email=? AND ${PENDING} LIMIT 1`).bind(normalizeEmail(email), nowIso(t)).first();
  return row !== null;
}

export type NewInvitation = { tripId: string; email: string; role: TripRole; displayName: string; invitedBy: string | null };
export type CreatedInvitation = { ok: true; id: string; token: string; expiresAt: string } | { ok: false; reason: "already_member" | "name_taken" | "owner_invited" | "not_waiting" | "changed" };
/** What must hold, in the transaction that writes, for an invitation a traveler sends: `keepOwners`, no traveler or owner invitation is waiting for the address; `onlyAgain`, a follower's is (it is sent again, never a first time). */
export interface InvitationRule {
  keepOwners?: boolean;
  onlyAgain?: boolean;
  /** Does what allowed the invitation still hold? Asked while nobody can use the link; if it says no, or fails, nobody ever can. */
  still?: () => Promise<boolean>;
}

/**
 * Invite an address to a trip. A newer invitation to the same address replaces the older pending one (a re-sent link
 * makes the old one stop working). Refused when the address is already a member, or when another member or another
 * pending invitation already has the display name (names are how trip data finds a person).
 */
export async function createInvitation(env: Pick<Env, "DB">, input: NewInvitation, t = Date.now(), rule: InvitationRule = {}): Promise<CreatedInvitation> {
  const email = normalizeEmail(input.email);
  const at = nowIso(t);
  const member = await env.DB.prepare(`SELECT 1 AS ok FROM trip_members m JOIN "user" u ON u.id=m.user_id WHERE m.trip_id=? AND u.email=? AND m.left_at IS NULL`).bind(input.tripId, email).first();
  if (member) return { ok: false, reason: "already_member" };
  const taken = await displayNameTaken(env, input.tripId, input.displayName, email, t);
  if (taken) return { ok: false, reason: "name_taken" };
  const token = newInvitationToken();
  const id = `inv-${b64url(crypto.getRandomValues(new Uint8Array(9)))}`;
  const expiresAt = nowIso(t + INVITATION_DAYS * 86_400_000);
  // Written as HELD (nobody can see, open or accept it), then opened in one transaction with the rules and with ending the older ones. In
  // between comes `still`, the approval in the trip's own database, which no transaction here can include. Whoever ends an approval changes
  // it first and then ends the address's links, held ones too (`revokeFollowerAccess`): so either `still` says no, or the link is ended.
  const mine = "FROM invitations i WHERE i.trip_id=? AND i.email=?";
  const waiting = "i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?";
  const rules = [
    ...(rule.keepOwners ? [`NOT EXISTS (SELECT 1 ${mine} AND i.role<>'follower' AND ${waiting})`] : []),
    ...(rule.onlyAgain ? [`EXISTS (SELECT 1 ${mine} AND i.role='follower' AND ${waiting})`] : []),
  ];
  const hold = env.DB.prepare("INSERT INTO invitations (id,trip_id,email,role,display_name,invited_by,token_hash,created_at,expires_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(
    id,
    input.tripId,
    email,
    input.role,
    input.displayName,
    input.invitedBy,
    await hashToken(token),
    at,
    expiresAt,
    HELD,
  );
  const open = env.DB.prepare(`UPDATE invitations SET revoked_at=NULL WHERE id=? AND revoked_at=?${rules.map((r) => ` AND ${r}`).join("")}`).bind(id, HELD, ...rules.flatMap(() => [input.tripId, email, at]));
  const endOlder = env.DB.prepare(`UPDATE invitations SET revoked_at=? WHERE trip_id=? AND email=? AND id<>? AND ${PENDING} AND EXISTS (SELECT 1 FROM invitations n WHERE n.id=? AND n.revoked_at IS NULL)`).bind(at, input.tripId, email, id, at, id);
  let opened: D1Result;
  if (rule.still) {
    await hold.run();
    if (!(await rule.still())) return { ok: false, reason: "changed" };
    [opened] = await env.DB.batch([open, endOlder]);
  } else [, opened] = await env.DB.batch([hold, open, endOlder]);
  if (!opened.meta.changes) return { ok: false, reason: (await refusedByRule(env, input.tripId, email, rule, t)) ?? "changed" };
  return { ok: true, id, token, expiresAt };
}

/**
 * Is this display name taken on the trip: by a member (also one who left: their name is in the history), or by a pending invitation
 * to another address? Names are compared the way the app compares them (`nameKey`: Unicode lower case after NFC), not by SQLite's
 * NOCASE, which folds only A-Z: "Élodie" and "élodie" are one name here. A trip that already holds such a pair keeps working
 * (everything is addressed by id); only a further one can no longer be made.
 */
export async function displayNameTaken(env: Pick<Env, "DB">, tripId: string, name: string, exceptEmail?: string, t = Date.now()): Promise<boolean> {
  const { results } = await env.DB.prepare(
    `SELECT m.display_name AS name FROM trip_members m JOIN "user" u ON u.id=m.user_id WHERE m.trip_id=? AND u.email<>?
     UNION ALL SELECT display_name FROM invitations WHERE trip_id=? AND email<>? AND ${PENDING}`,
  )
    .bind(tripId, exceptEmail ?? "", tripId, exceptEmail ?? "", nowIso(t))
    .all<{ name: string }>();
  const key = nameKey(name);
  return results.some((r) => nameKey(r.name) === key);
}

/** Whether an owner's invitation as a traveler or an owner is waiting for this address: only an owner may put another in its place. */
export async function pendingAboveFollower(env: Pick<Env, "DB">, tripId: string, email: string, t = Date.now()): Promise<boolean> {
  return !!(await env.DB.prepare(`SELECT 1 AS ok FROM invitations WHERE trip_id=? AND email=? AND role<>'follower' AND ${PENDING}`).bind(tripId, normalizeEmail(email), nowIso(t)).first());
}
/** Which part of `rule` does not hold now, or null: what a caller asks first, and what `createInvitation` asks when its write was held back. */
export async function refusedByRule(env: Pick<Env, "DB">, tripId: string, email: string, rule: InvitationRule, t = Date.now()): Promise<"owner_invited" | "not_waiting" | null> {
  if (rule.keepOwners && (await pendingAboveFollower(env, tripId, email, t))) return "owner_invited";
  if (!rule.onlyAgain) return null;
  const waiting = await env.DB.prepare(`SELECT 1 AS ok FROM invitations WHERE trip_id=? AND email=? AND role='follower' AND ${PENDING}`).bind(tripId, normalizeEmail(email), nowIso(t)).first();
  return waiting ? null : "not_waiting";
}
export const INVITED_BY_OWNER = "An owner has already invited this person";

/** The pending invitation a token belongs to, or null (unknown, expired, used or withdrawn: one answer for all). */
export async function pendingInvitationByToken(env: Pick<Env, "DB">, token: string, t = Date.now()): Promise<InvitationRow | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return env.DB.prepare(`SELECT * FROM invitations WHERE token_hash=? AND ${PENDING}`).bind(await hashToken(token), nowIso(t)).first<InvitationRow>();
}

export type Accepted = { ok: true; tripId: string; role: TripRole; displayName: string } | { ok: false; reason: "unusable" | "wrong_account" | "name_taken" };

/**
 * Accept an invitation as a signed-in user: the invitation must be pending, for this trip (when `tripId` is given) and for
 * this account's own address. One batch (a transaction) adds the membership and marks the invitation used, so two clicks
 * make one membership and the second finds the invitation used.
 */
export async function acceptInvitation(env: Pick<Env, "DB">, token: string, user: UserRow, tripId?: string, t = Date.now()): Promise<Accepted> {
  const inv = await pendingInvitationByToken(env, token, t);
  if (!inv || (tripId !== undefined && inv.trip_id !== tripId)) return { ok: false, reason: "unusable" };
  return acceptRow(env, inv, user, t);
}

/**
 * Accept a pending invitation by its id, as the signed-in account it was sent to (the portal's list of what a person has been
 * invited to). The signed-in address, not a token, proves who is asking: an invitation for another address is "unusable" here,
 * so one account can neither accept nor learn of another's.
 */
export async function acceptInvitationById(env: Pick<Env, "DB">, id: string, user: UserRow, t = Date.now()): Promise<Accepted> {
  const inv = await env.DB.prepare(`SELECT * FROM invitations WHERE id=? AND email=? AND ${PENDING}`).bind(id, normalizeEmail(user.email), nowIso(t)).first<InvitationRow>();
  if (!inv) return { ok: false, reason: "unusable" };
  return acceptRow(env, inv, user, t);
}

async function acceptRow(env: Pick<Env, "DB">, inv: InvitationRow, user: UserRow, t: number): Promise<Accepted> {
  if (inv.email !== normalizeEmail(user.email)) return { ok: false, reason: "wrong_account" };
  const at = nowIso(t);
  // The database refuses the same name (A-Z folded); this refuses it the way the app compares names too.
  if (await displayNameTaken(env, inv.trip_id, inv.display_name, inv.email, t)) return { ok: false, reason: "name_taken" };
  try {
    const [add, mark] = await env.DB.batch([
      // A conflict on (trip, user) means they are a member already (the invitation is simply used up) or they left earlier: they come back
      // as the same account (their history is theirs again), under the name and role of this invitation. A clash on the
      // display name is not ignored: it fails the batch (nothing is written) and is reported.
      env.DB.prepare(
        `INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by)
         SELECT trip_id, ?, role, display_name, ?, invited_by FROM invitations WHERE id=? AND ${PENDING}
         ON CONFLICT (trip_id, user_id) DO UPDATE SET left_at=NULL, role=excluded.role, display_name=excluded.display_name, added_by=excluded.added_by WHERE trip_members.left_at IS NOT NULL`,
      ).bind(user.id, at, inv.id, at),
      env.DB.prepare(`UPDATE invitations SET accepted_at=? WHERE id=? AND ${PENDING}`).bind(at, inv.id, at),
    ]);
    if (!mark.meta.changes && !add.meta.changes) return { ok: false, reason: "unusable" };
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return { ok: false, reason: "name_taken" };
    throw e;
  }
  return { ok: true, tripId: inv.trip_id, role: inv.role, displayName: inv.display_name };
}

/** What an address has been invited to and has not yet answered: for the portal. Only this address's own invitations. */
export async function pendingInvitationsForEmail(
  env: Pick<Env, "DB">,
  email: string,
  t = Date.now(),
): Promise<{ id: string; trip_id: string; settings: string; role: TripRole; expires_at: string; inviter: string | null }[]> {
  const { results } = await env.DB.prepare(
    `SELECT i.id AS id, i.trip_id AS trip_id, t.settings AS settings, i.role AS role, i.expires_at AS expires_at,
            (SELECT display_name FROM trip_members m WHERE m.trip_id=i.trip_id AND m.user_id=i.invited_by) AS inviter
       FROM invitations i JOIN trips t ON t.id=i.trip_id
      WHERE i.email=? AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ? ORDER BY i.created_at DESC LIMIT 50`,
  )
    .bind(normalizeEmail(email), nowIso(t))
    .all<{ id: string; trip_id: string; settings: string; role: TripRole; expires_at: string; inviter: string | null }>();
  return results;
}

export interface InvitationView {
  id: string;
  email: string;
  role: TripRole;
  display_name: string;
  invited_by: string | null;
  /** The inviter's account id (what to compare to know whether it is yours). */
  invited_by_id: string | null;
  created_at: string;
  expires_at: string;
  status: "pending" | "accepted" | "revoked" | "expired";
}
/** A trip's invitations, newest first, with the inviter's display name. */
export async function listInvitations(env: Pick<Env, "DB">, tripId: string, t = Date.now()): Promise<InvitationView[]> {
  const { results } = await env.DB.prepare(
    `SELECT i.*, (SELECT display_name FROM trip_members m WHERE m.trip_id=i.trip_id AND m.user_id=i.invited_by) AS inviter
       FROM invitations i WHERE i.trip_id=? AND i.revoked_at IS NOT '${HELD}' ORDER BY i.created_at DESC LIMIT 200`,
  )
    .bind(tripId)
    .all<InvitationRow & { inviter: string | null }>();
  const at = nowIso(t);
  return results.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    display_name: r.display_name,
    invited_by: r.inviter,
    invited_by_id: r.invited_by,
    created_at: r.created_at,
    expires_at: r.expires_at,
    status: r.accepted_at ? "accepted" : r.revoked_at ? "revoked" : r.expires_at <= at ? "expired" : "pending",
  }));
}

/** Withdraw a pending invitation of this trip. False when there is none (already used, withdrawn or unknown). */
export async function revokeInvitation(env: Pick<Env, "DB">, tripId: string, id: string, t = Date.now()): Promise<boolean> {
  const at = nowIso(t);
  const r = await env.DB.prepare(`UPDATE invitations SET revoked_at=? WHERE id=? AND trip_id=? AND ${PENDING}`).bind(at, id, tripId, at).run();
  return (r.meta.changes ?? 0) > 0;
}

// ---------- members ----------
/** SQL: the trip has an owner other than this account whose account is on (roadmap U.5b: an owner who was turned off does not count). */
const ANOTHER_OWNER_ON = (trip: string, user: string) =>
  `EXISTS (SELECT 1 FROM trip_members o WHERE o.trip_id=${trip} AND o.role='owner' AND o.left_at IS NULL AND o.user_id<>${user} AND o.user_id NOT IN (SELECT user_id FROM account_disabled))`;
/** SQL: another platform admin whose account is on. */
const ANOTHER_ADMIN_ON = (user: string) => `EXISTS (SELECT 1 FROM account_grants g WHERE g."grant"='platform.admin' AND g.user_id<>${user} AND g.user_id NOT IN (SELECT user_id FROM account_disabled))`;

/** Change a member's role. Never leaves a trip without an owner whose account is on (one statement checks, so two changes at once cannot both pass). */
export async function setMemberRole(env: Pick<Env, "DB">, tripId: string, userId: string, role: TripRole): Promise<"ok" | "last_owner" | "not_found"> {
  const r = await env.DB.prepare(
    `UPDATE trip_members SET role=?1 WHERE trip_id=?2 AND user_id=?3 AND left_at IS NULL
       AND (role<>'owner' OR ?1='owner' OR ${ANOTHER_OWNER_ON("?2", "?3")})`,
  )
    .bind(role, tripId, userId)
    .run();
  if (r.meta.changes) return "ok";
  const exists = await env.DB.prepare("SELECT role FROM trip_members WHERE trip_id=? AND user_id=? AND left_at IS NULL").bind(tripId, userId).first();
  return exists ? "last_owner" : "not_found";
}

/**
 * Remove a member: their row stays with `left_at` set (their history keeps its name, worker/people.ts) and every access check and roster
 * reads `left_at IS NULL`, so the next request they make is refused. Never removes the last owner.
 */
export async function removeMember(env: Pick<Env, "DB">, tripId: string, userId: string): Promise<"ok" | "last_owner" | "not_found"> {
  const r = await env.DB.prepare(
    `UPDATE trip_members SET left_at=?3 WHERE trip_id=?1 AND user_id=?2 AND left_at IS NULL
       AND (role<>'owner' OR ${ANOTHER_OWNER_ON("?1", "?2")})`,
  )
    .bind(tripId, userId, nowIso())
    .run();
  if (r.meta.changes) return "ok";
  const exists = await env.DB.prepare("SELECT role FROM trip_members WHERE trip_id=? AND user_id=? AND left_at IS NULL").bind(tripId, userId).first();
  return exists ? "last_owner" : "not_found";
}

/**
 * End a follower's way in by address: withdraw any pending invitation to this trip and remove their membership if they
 * have joined. Used when a person is removed from the follower list, or their address changes. One batch.
 */
export async function revokeFollowerAccess(env: Pick<Env, "DB">, tripId: string, email: string, t = Date.now()): Promise<void> {
  const at = nowIso(t);
  const e = normalizeEmail(email);
  await env.DB.batch([
    env.DB.prepare(`UPDATE invitations SET revoked_at=? WHERE trip_id=? AND email=? AND role='follower' AND (revoked_at=? OR (${PENDING}))`).bind(at, tripId, e, HELD, at),
    env.DB.prepare(`UPDATE trip_members SET left_at=? WHERE trip_id=? AND role='follower' AND left_at IS NULL AND user_id IN (SELECT id FROM "user" WHERE email=?)`).bind(at, tripId, e),
  ]);
}

/** End a joined follower's way in by account: their membership is removed (they are refused on their next request). */
export async function revokeFollowerAccessById(env: Pick<Env, "DB">, tripId: string, userId: string, t = Date.now()): Promise<void> {
  await env.DB.prepare(`UPDATE trip_members SET left_at=? WHERE trip_id=? AND role='follower' AND left_at IS NULL AND user_id=?`).bind(nowIso(t), tripId, userId).run();
}

/**
 * Change a member's display name (the one row trip data resolves their id to). Refused when another member (also one who left: their
 * name is in the history), or a pending invitation, already has it. `name_taken` also covers two names that differ only by case.
 */
export async function renameMember(env: Pick<Env, "DB">, tripId: string, userId: string, name: string): Promise<"ok" | "name_taken" | "not_found"> {
  const m = await env.DB.prepare('SELECT u.email AS email FROM trip_members t JOIN "user" u ON u.id=t.user_id WHERE t.trip_id=? AND t.user_id=? AND t.left_at IS NULL').bind(tripId, userId).first<{ email: string }>();
  if (!m) return "not_found";
  if (await displayNameTaken(env, tripId, name, m.email)) return "name_taken";
  try {
    await env.DB.prepare("UPDATE trip_members SET display_name=? WHERE trip_id=? AND user_id=? AND left_at IS NULL").bind(name, tripId, userId).run();
    return "ok";
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return "name_taken";
    throw e;
  }
}

/** The trips an account belongs to, for the portal: only its own memberships. */
export async function membershipsOf(env: Pick<Env, "DB">, userId: string): Promise<{ trip_id: string; hostname: string; settings: string; theme: string | null; role: TripRole; status: "live" | "pending_address" }[]> {
  const { results } = await env.DB.prepare(
    `SELECT t.id AS trip_id, t.hostname AS hostname, t.settings AS settings, t.theme AS theme, m.role AS role, t.status AS status
       FROM trip_members m JOIN trips t ON t.id=m.trip_id WHERE m.user_id=? AND m.left_at IS NULL ORDER BY t.created_at, t.id`,
  )
    .bind(userId)
    .all<{ trip_id: string; hostname: string; settings: string; theme: string | null; role: TripRole; status: "live" | "pending_address" }>();
  return results;
}

// ---------- a trip's people in an export, and back ----------
/** The trip's whole membership (also those who left), as an export names them: id, display name, role. No address. */
export async function exportRoster(env: Pick<Env, "DB">, tripId: string): Promise<{ id: string; name: string; role: TripRole; left: boolean }[]> {
  const { results } = await env.DB.prepare("SELECT user_id AS id, display_name AS name, role, left_at AS leftAt FROM trip_members WHERE trip_id=? ORDER BY created_at, display_name").bind(tripId).all<{ id: string; name: string; role: TripRole; leftAt: string | null }>();
  return results.map((r) => ({ id: r.id, name: r.name, role: r.role, left: Boolean(r.leftAt) }));
}

export interface RosterRestore {
  /** Accounts that exist and now have their membership of this trip back, as the export had it. */
  restored: number;
  /** Already members of this trip: left as they are. */
  already: number;
  /** Named in the export but with no account here (or a display name another member has): to be invited again. Their history shows under the name the export had. */
  reinvite: { id: string; name: string; reason: "no_account" | "name_taken" }[];
}

/**
 * After a trip database was imported (possibly into a NEW trip id): give every person of the export who still has an account their
 * membership back, with the display name and role the export had (and `left_at` for those who had left). The rest are reported: an
 * account that does not exist here cannot be recreated from an export (it has no address), so those people are invited again by an
 * owner; their words stay under their id and show with the name the export had until then (worker/people.ts).
 */
export async function restoreRoster(env: Pick<Env, "DB">, tripId: string, roster: readonly { id: string; name: string; role: TripRole; left: boolean }[], at = nowIso()): Promise<RosterRestore> {
  const out: RosterRestore = { restored: 0, already: 0, reinvite: [] };
  const held = new Map((await env.DB.prepare("SELECT user_id, display_name FROM trip_members WHERE trip_id=?").bind(tripId).all<{ user_id: string; display_name: string }>()).results.map((r) => [r.user_id, nameKey(r.display_name)]));
  for (const p of roster) {
    const account = await env.DB.prepare('SELECT 1 AS ok FROM "user" WHERE id=?').bind(p.id).first();
    if (!account) {
      out.reinvite.push({ id: p.id, name: p.name, reason: "no_account" });
      continue;
    }
    // A name another member of this trip has, by the app's comparison (the database's own unique index folds only A-Z).
    if (!held.has(p.id) && [...held.values()].includes(nameKey(p.name))) {
      out.reinvite.push({ id: p.id, name: p.name, reason: "name_taken" });
      continue;
    }
    try {
      const r = await env.DB.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at,added_by,left_at) VALUES (?,?,?,?,?,NULL,?) ON CONFLICT (trip_id, user_id) DO NOTHING")
        .bind(tripId, p.id, p.role, p.name, at, p.left ? at : null)
        .run();
      if (r.meta.changes) {
        out.restored++;
        held.set(p.id, nameKey(p.name));
      }
      else out.already++;
    } catch (e) {
      if (!/UNIQUE/i.test(String(e))) throw e;
      out.reinvite.push({ id: p.id, name: p.name, reason: "name_taken" });
    }
  }
  return out;
}

// ---------- grants ----------
export interface GrantRow {
  grant: Grant;
  max_trips: number | null;
  granted_by: string | null;
  created_at: string;
}
export async function grantsOf(env: Pick<Env, "DB">, userId: string): Promise<GrantRow[]> {
  const { results } = await env.DB.prepare('SELECT "grant" AS "grant", max_trips, granted_by, created_at FROM account_grants WHERE user_id=? ORDER BY "grant"').bind(userId).all<GrantRow>();
  return results;
}
export async function hasGrant(env: Pick<Env, "DB">, userId: string, grant: Grant): Promise<boolean> {
  return (await env.DB.prepare('SELECT 1 AS ok FROM account_grants WHERE user_id=? AND "grant"=?').bind(userId, grant).first()) !== null;
}
export async function setGrant(env: Pick<Env, "DB">, userId: string, grant: Grant, by: string | null, maxTrips: number | null = null): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO account_grants (user_id,"grant",max_trips,granted_by,created_at) VALUES (?,?,?,?,?) ON CONFLICT (user_id,"grant") DO UPDATE SET max_trips=excluded.max_trips, granted_by=excluded.granted_by',
  )
    .bind(userId, grant, maxTrips, by, nowIso())
    .run();
}
/** Removing the last `platform.admin` (of the accounts that are on) would leave nobody able to grant anything: refuse it. */
export async function removeGrantSafely(env: Pick<Env, "DB">, userId: string, grant: Grant): Promise<"ok" | "last_admin" | "not_found"> {
  const r =
    grant === "platform.admin"
      ? await env.DB.prepare(`DELETE FROM account_grants WHERE user_id=?1 AND "grant"='platform.admin' AND ${ANOTHER_ADMIN_ON("?1")}`).bind(userId).run()
      : await env.DB.prepare('DELETE FROM account_grants WHERE user_id=? AND "grant"=?').bind(userId, grant).run();
  if (r.meta.changes) return "ok";
  return (await hasGrant(env, userId, grant)) ? "last_admin" : "not_found";
}

// ---------- turning an account off (roadmap U.5b) ----------
/** Has a platform admin turned this account off? */
export async function isAccountOff(env: Pick<Env, "DB">, userId: string): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS ok FROM account_disabled WHERE user_id=?").bind(userId).first()) !== null;
}

/**
 * Turn an account off: it cannot sign in again and every session it has ends. Its rows stay (memberships, grants, what it wrote), by
 * account id. Refused for the last platform admin whose account is on, and for an account that is the last owner (whose account is on)
 * of any trip. One batch, so the check, the row and the end of its sessions happen together, and two requests at once cannot both pass.
 */
export async function turnAccountOff(env: Pick<Env, "DB">, userId: string, by: string, t = Date.now()): Promise<"ok" | "already" | "not_found" | "last_admin" | "last_owner"> {
  const [add] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO account_disabled (user_id, disabled_at, disabled_by)
       SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM "user" WHERE id=?1)
         AND NOT EXISTS (SELECT 1 FROM account_disabled WHERE user_id=?1)
         AND (NOT EXISTS (SELECT 1 FROM account_grants WHERE user_id=?1 AND "grant"='platform.admin') OR ${ANOTHER_ADMIN_ON("?1")})
         AND NOT EXISTS (SELECT 1 FROM trip_members m WHERE m.user_id=?1 AND m.role='owner' AND m.left_at IS NULL AND NOT ${ANOTHER_OWNER_ON("m.trip_id", "?1")})`,
    ).bind(userId, nowIso(t), by),
    env.DB.prepare('DELETE FROM session WHERE "userId"=?1 AND EXISTS (SELECT 1 FROM account_disabled WHERE user_id=?1)').bind(userId),
  ]);
  if (add.meta.changes) return "ok";
  if (!(await env.DB.prepare('SELECT 1 AS ok FROM "user" WHERE id=?').bind(userId).first())) return "not_found";
  if (await isAccountOff(env, userId)) return "already";
  const admin = await env.DB.prepare(`SELECT 1 AS ok FROM account_grants WHERE user_id=?1 AND "grant"='platform.admin' AND NOT ${ANOTHER_ADMIN_ON("?1")}`).bind(userId).first();
  return admin ? "last_admin" : "last_owner";
}

/**
 * A session just written for an account that is off now (a sign-in that passed its check while a platform admin turned the account off,
 * roadmap Q.1) is deleted at once: true when it was. One statement, so the check and the delete cannot be split by another write.
 */
export async function endSessionIfOff(env: Pick<Env, "DB">, sessionId: string, userId: string): Promise<boolean> {
  const r = await env.DB.prepare("DELETE FROM session WHERE id=?1 AND EXISTS (SELECT 1 FROM account_disabled WHERE user_id=?2)").bind(sessionId, userId).run();
  return r.meta.changes > 0;
}

/**
 * Turn an account on again: it can sign in, afresh. Any session row left from while it was off (none should be: turning off ends them,
 * and a raced one is deleted as it is made) ends here too, in the same batch, so turning on never brings an old session back to life.
 * "already" when it was not off (and then no session is touched).
 */
export async function turnAccountOn(env: Pick<Env, "DB">, userId: string): Promise<"ok" | "already" | "not_found"> {
  if (!(await env.DB.prepare('SELECT 1 AS ok FROM "user" WHERE id=?').bind(userId).first())) return "not_found";
  const [, r] = await env.DB.batch([
    env.DB.prepare('DELETE FROM session WHERE "userId"=?1 AND EXISTS (SELECT 1 FROM account_disabled WHERE user_id=?1)').bind(userId),
    env.DB.prepare("DELETE FROM account_disabled WHERE user_id=?").bind(userId),
  ]);
  return r.meta.changes ? "ok" : "already";
}
