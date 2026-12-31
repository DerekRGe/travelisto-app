/**
 * The follower list a traveler keeps (the app's "People" page), on top of invitations and memberships.
 *
 * A follower is a person with the `follower` role on this trip (worker/accounts.ts). This module keeps the list the app shows
 * (the per-trip `family_members` table: who was added, by whom, waiting for a second traveler's approval or active, and the
 * events) and turns each step into what actually lets someone in:
 *   - added by an owner (or when the trip's `followerApproval` is "none")  -> active at once -> an invitation is sent;
 *   - added by a traveler                                                    -> pending; another traveler approves -> an invitation is sent;
 *   - removed, declined, or their address changed                            -> the invitation is withdrawn and the membership removed.
 * The invitation (shared database) is what the person accepts after signing in with a code; accepting adds the `trip_members`
 * row. Access therefore never depends on this table: `family_members` is the record of the approval flow, `trip_members` is
 * the door. Where a step needs both, the one that ENDS access happens first, so a failure in between leaves someone out, never in.
 *
 * Who is on the list is an account id once they have an account. Before that the record holds the invitation data (address, name,
 * language) and nothing else: see worker/follower-records.ts. Who added, approved or did something is the account id of that person.
 */
import { z } from "zod";
import { NAME_AT_MESSAGE, NAME_WITHOUT_AT } from "../src/shared/name-key";
import { FAMILY_CAP_PER_TRAVELER, type FamilyAccessStatus, type FamilyEvent, type FamilyInvite, type FamilyMember, type FamilyState, type Lang, type NewFamilyResult } from "../src/shared/api";
import { tripSettings } from "../src/shared/trip-settings";
import { devAllowed } from "./dev";
import { displayNameTaken, ensureRoster, forgetRoster, INVITED_BY_OWNER, normalizeEmail, pendingAboveFollower, renameMember, revokeFollowerAccess, revokeFollowerAccessById } from "./accounts";
import { issueInvitation } from "./account-routes";
import { isAdmin } from "./auth";
import { all, newId, now } from "./db";
import type { App, Ctx, Env } from "./env";
import { type FamilyEventRow, type FamilyRow, FAMILY_COLS, familyEventOut, familyOut, settleRecord } from "./follower-records";
import { err, lang, parse } from "./http";
import { appLink, inviteFor } from "./invite";
import { langFor, notify, travelersExceptId } from "./notify";
import { clip, say } from "./notify-words";
import { asPersonId, nameOf, type PersonId } from "./people";
import { currentTrip, tripData } from "./trip-context";

const familyEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i, "enter a valid email address");
const familyName = z.string().trim().min(1, "name is required").max(60).regex(NAME_WITHOUT_AT, NAME_AT_MESSAGE);

/**
 * What the Family page's notice reads: `connected` is whether the Worker can send mail at all (a key is set, or this is local
 * development, where mail is captured). Without it an invitation still exists and its link can be handed over by hand.
 */
const mailStatus = (env: Env, c: Ctx): FamilyAccessStatus => ({ connected: Boolean(env.RESEND_API_KEY?.trim()) || devAllowed(env, new URL(c.req.url)), synced_at: null, error: null });

/** The person a record is about, as far as an event needs to name them: their account, else the invitation data. */
type Subject = Pick<FamilyRow, "id" | "user_id" | "invitee_email" | "invitee_name">;

/** `onlyIf`: an SQL condition (with its binds) that must hold for the event to be recorded, e.g. "the earlier write took effect". */
const familyEvent = (db: D1Database, m: Subject, action: FamilyEvent["action"], by: PersonId, detail?: string, onlyIf?: { sql: string; binds: unknown[] }) =>
  db
    .prepare(
      onlyIf
        ? `INSERT INTO family_events (id,member_id,subject_id,invitee_email,invitee_name,action,by_user_id,detail,at) SELECT ?,?,?,?,?,?,?,?,? WHERE ${onlyIf.sql}`
        : "INSERT INTO family_events (id,member_id,subject_id,invitee_email,invitee_name,action,by_user_id,detail,at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .bind(newId("fe"), m.id, m.user_id, m.user_id ? null : m.invitee_email, m.user_id ? null : m.invitee_name, action, by, detail ?? null, now(), ...(onlyIf?.binds ?? []));

/** The roster after something changed it (a membership ended, a name changed): the rest of the request reads the new one. */
async function reloadRoster(env: Env) {
  forgetRoster();
  await ensureRoster(env);
}

/** The record, settled against the roster (a person who has accepted since is their account now). */
async function getRecord(db: D1Database, id: string): Promise<FamilyRow | null> {
  const row = await db.prepare(`${FAMILY_COLS} WHERE id=?`).bind(id).first<FamilyRow>();
  return row ? settleRecord(row) : null;
}

/** The address a record is for: the account's, once there is one, else the invitation's. */
async function emailOf(row: FamilyRow): Promise<string> {
  return familyOut(row).email;
}

/** Not already on the trip (any role), and not already on the follower list (other than `exceptId`). */
async function familyEmailFree(c: Ctx, email: string, exceptId?: string): Promise<string | null> {
  if ((await ensureRoster(c.env)).byEmail.has(email)) return "That email already belongs to someone on the trip";
  const row = await tripData().prepare("SELECT id FROM family_members WHERE invitee_email=?").bind(email).first<{ id: string }>();
  if (!isAdmin(c) && (await pendingAboveFollower(c.env, currentTrip()!.id, email))) return INVITED_BY_OWNER;
  return row && row.id !== exceptId ? "That email is already on the family list" : null;
}

/** A name another member of the trip already has (names are how people recognise each other), other than the follower's own address. */
async function nameTaken(c: Ctx, name: string, exceptEmail?: string): Promise<boolean> {
  return displayNameTaken(c.env, currentTrip()!.id, name, exceptEmail ? normalizeEmail(exceptEmail) : undefined);
}

/** A traveler already has this name (the follower list refuses it first, with a clearer message than "taken"). */
const travelerHasName = async (c: Ctx, name: string) => (await ensureRoster(c.env)).members.some((m) => m.role !== "follower" && m.name.toLowerCase() === name.toLowerCase());

/** The language to write to them in: the one asked for, else the one they chose (on the record before they join, in their preferences after), else the one on their account, else English (`langFor`, worker/notify.ts). */
async function savedLang(env: Env, m: Pick<FamilyRow, "user_id" | "invitee_lang">, preferred?: Lang): Promise<Lang> {
  if (preferred) return preferred;
  if (m.invitee_lang) return m.invitee_lang;
  if (!m.user_id) return "en";
  const saved = await tripData().prepare("SELECT lang FROM user_prefs WHERE user_id=?").bind(m.user_id).first<{ lang: Lang }>().catch(() => null);
  return langFor(env, asPersonId(m.user_id), saved?.lang);
}

/** Whether this record is still approved, for this address: a removal or a new address may have come while a link was being made. */
const stillApproved = async (id: string, email: string) => !!(await tripData().prepare("SELECT 1 AS ok FROM family_members WHERE id=? AND invitee_email=? AND status='active'").bind(id, email).first());

/**
 * Invite an ACTIVE follower: create the invitation (replacing an older one) and, if `send`, email its link. The message a
 * traveler can pass on by hand carries the same link. If the invitation cannot be made the message says an email will follow
 * and `emailed` stays false: nothing here claims a send that did not happen.
 */
async function inviteActive(c: Ctx, m: FamilyRow, preferred: Lang | undefined, send: boolean): Promise<FamilyInvite | Response> {
  const lng = await savedLang(c.env, m, preferred);
  const name = familyOut(m).name;
  // The invitation is from whoever added them (the one a second traveler approved for), not from the approver.
  const adder = (await ensureRoster(c.env)).byUser.get(m.added_by_id);
  const by = adder ? { userId: adder.userId, name: adder.name } : { userId: c.get("userId"), name: nameOf(c.get("userId")) };
  // Already joined: the plain address works, they just sign in.
  if (m.user_id || !m.invitee_email) return inviteFor(c.env, { name }, lng, by.name, appLink(c.env));
  const email = m.invitee_email;
  const r = await issueInvitation(c, { email, role: "follower", name, lang: lng, send, by, still: () => stillApproved(m.id, email) });
  if (r.ok) return { ...inviteFor(c.env, { name }, lng, by.name, r.link), ...(r.emailed ? { emailed: true } : {}) };
  if (r.already_member) return inviteFor(c.env, { name }, lng, by.name, appLink(c.env));
  if (r.status === 429) c.header("Retry-After", "3600");
  return err(c, r.status, r.error);
}

export function registerFamilyRoutes(app: App) {
  app.get("/family", async (c) => {
    await ensureRoster(c.env);
    const rows = await all<FamilyRow>(tripData(), `${FAMILY_COLS} ORDER BY status DESC, created_at ASC`);
    const members = await Promise.all(rows.map(settleRecord)); // a person who has accepted since is their account now
    const events = await all<FamilyEventRow>(tripData(), "SELECT * FROM family_events ORDER BY at DESC LIMIT 50");
    const state: FamilyState = { members: members.map(familyOut), events: events.map(familyEventOut), cap: FAMILY_CAP_PER_TRAVELER, access: mailStatus(c.env, c) };
    return c.json(state);
  });

  app.post("/family", async (c) => {
    const [body, bad] = await parse(c, z.object({ email: familyEmail, name: familyName, lang: lang.optional() }).strict());
    if (bad) return bad;
    const me = c.get("userId");
    if (await travelerHasName(c, body.name)) return err(c, 400, "name: pick a name that isn't a traveler's");
    if (await nameTaken(c, body.name)) return err(c, 400, "name: someone on the trip already has that name");
    const taken = await familyEmailFree(c, body.email);
    if (taken) return err(c, 409, taken);
    const mine = await tripData().prepare("SELECT COUNT(*) AS n FROM family_members WHERE added_by_id=?").bind(me).first<{ n: number }>();
    if ((mine?.n ?? 0) >= FAMILY_CAP_PER_TRAVELER) return err(c, 409, `You can add up to ${FAMILY_CAP_PER_TRAVELER} people. Remove someone first.`);
    const t = now();
    // An owner's own additions need no second approval, and a trip can turn the second approval off; otherwise it still takes another traveler.
    const auto = isAdmin(c) || tripSettings().followerApproval === "none";
    const row: FamilyRow = {
      id: newId("fam"),
      user_id: null,
      invitee_email: body.email,
      invitee_name: body.name,
      invitee_lang: body.lang ?? null, // the language they will see on first sign-in: it moves to their preferences when they join
      status: auto ? "active" : "pending",
      added_by_id: me,
      approved_by_id: auto ? me : null,
      approved_at: auto ? t : null,
      created_at: t,
      updated_at: t,
    };
    try {
      await tripData().batch([
        tripData()
          .prepare("INSERT INTO family_members (id,user_id,invitee_email,invitee_name,invitee_lang,status,added_by_id,approved_by_id,approved_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
          .bind(row.id, null, row.invitee_email, row.invitee_name, row.invitee_lang, row.status, row.added_by_id, row.approved_by_id, row.approved_at, t, t),
        familyEvent(tripData(), row, "added", me),
        ...(auto ? [familyEvent(tripData(), row, "approved", me)] : []),
      ]);
    } catch (e) {
      if (/UNIQUE/i.test(String(e))) return err(c, 409, "That email is already on the family list");
      throw e;
    }
    let invite: FamilyInvite;
    if (auto) {
      // Added and approved: the invitation goes out now. If it cannot be made (a limit), say so: the person is on the list as
      // approved and the adder can ask for their invite again later (POST /family/:id/invite).
      const sent = await inviteActive(c, row, body.lang, true);
      if (sent instanceof Response) return sent;
      invite = sent;
    } else {
      invite = inviteFor(c.env, { name: body.name }, await savedLang(c.env, row, body.lang), nameOf(me), null);
      // The other travelers are told there's a request waiting (it also shows under Waiting for approval).
      c.executionCtx.waitUntil(
        notify(c.env, {
          to: travelersExceptId(me),
          kind: "family-request",
          title: say((w) => w.familyRequest.title),
          body: say((w) => w.familyRequest.body(clip(nameOf(me), 25), clip(body.name, 25))),
          url: "/family",
          dedupe: `family-request:${row.id}`,
        }),
      );
    }
    return c.json({ ...familyOut(row), invite } satisfies NewFamilyResult);
  });

  /** The ready-to-send message again, with a fresh link (the earlier link stops working), for whoever added them (or an owner). A POST: it ends the link already sent. */
  app.post("/family/:id/invite", async (c) => {
    await ensureRoster(c.env);
    const member = await getRecord(tripData(), c.req.param("id"));
    if (!member) return err(c, 404, "Not found");
    if (member.added_by_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the traveler who added them can send this");
    if (member.status !== "active") return c.json(inviteFor(c.env, { name: familyOut(member).name }, await savedLang(c.env, member), nameOf(member.added_by_id), null));
    const r = await inviteActive(c, member, undefined, false);
    return r instanceof Response ? r : c.json(r);
  });

  app.patch("/family/:id", async (c) => {
    const [body, bad] = await parse(c, z.object({ email: familyEmail.optional(), name: familyName.optional() }).strict());
    if (bad) return bad;
    const id = c.req.param("id");
    await ensureRoster(c.env);
    const member = await getRecord(tripData(), id);
    if (!member) return err(c, 404, "Not found");
    const me = c.get("userId");
    if (member.added_by_id !== me && !isAdmin(c)) return err(c, 403, "Only the traveler who added them can change this");
    const current = familyOut(member);
    if (body.name && (await travelerHasName(c, body.name))) return err(c, 400, "name: pick a name that isn't a traveler's");
    if (body.name && (await nameTaken(c, body.name, current.email))) return err(c, 400, "name: someone on the trip already has that name");
    const emailChanged = body.email !== undefined && body.email !== current.email;
    if (emailChanged) {
      const taken = await familyEmailFree(c, body.email!, id);
      if (taken) return err(c, 409, taken);
    }
    const nameChanged = body.name !== undefined && body.name !== current.name;
    const detail = [emailChanged ? "email" : "", nameChanged ? "name" : ""].filter(Boolean).join(", ");
    if (!detail) return c.json(current);
    const tripId = currentTrip()!.id;
    const t = now();
    // A new address is a new person as far as sign-in goes: it needs approving again, and the old way in is closed first (someone is out, never in).
    if (emailChanged && member.status === "active") {
      if (member.user_id) await revokeFollowerAccessById(c.env, tripId, member.user_id);
      else await revokeFollowerAccess(c.env, tripId, current.email);
      await reloadRoster(c.env);
    }
    // Written only if the record is still as we read it.
    const applied = { sql: "EXISTS (SELECT 1 FROM family_members WHERE id=? AND updated_at=?)", binds: [id, t] };
    const next: FamilyRow = emailChanged
      ? { ...member, user_id: null, invitee_email: body.email!, invitee_name: body.name ?? current.name, status: "pending", approved_by_id: null, approved_at: null, updated_at: t }
      : { ...member, invitee_name: member.user_id ? null : (body.name ?? member.invitee_name), updated_at: t };
    // A joined follower's name is the roster's: it is renamed there (one row), and the record keeps no copy.
    if (!emailChanged && nameChanged && member.user_id) {
      const r = await renameMember(c.env, tripId, member.user_id, body.name!);
      if (r !== "ok") return err(c, r === "name_taken" ? 400 : 404, r === "name_taken" ? "name: someone on the trip already has that name" : "Not found");
      await reloadRoster(c.env);
    }
    try {
      const res = await tripData().batch([
        tripData()
          .prepare("UPDATE family_members SET user_id=?,invitee_email=?,invitee_name=?,status=?,approved_by_id=?,approved_at=?,updated_at=? WHERE id=? AND status=? AND user_id IS ? AND invitee_email IS ?")
          .bind(next.user_id, next.invitee_email, next.invitee_name, next.status, next.approved_by_id, next.approved_at, t, id, member.status, member.user_id, member.invitee_email),
        familyEvent(tripData(), member.user_id ? member : next, "edited", me, detail, applied),
      ]);
      if (!res[0].meta.changes) return err(c, 409, "It changed while you were looking. Reload and try again.");
    } catch (e) {
      if (/UNIQUE/i.test(String(e))) return err(c, 409, "That email is already on the family list");
      throw e;
    }
    if (emailChanged && member.status === "active") await revokeFollowerAccess(c.env, tripId, current.email); // again: a link made meanwhile (see the removal below)
    return c.json(familyOut((await getRecord(tripData(), id)) ?? next));
  });

  app.post("/family/:id/approve", async (c) => {
    const id = c.req.param("id");
    await ensureRoster(c.env);
    const member = await getRecord(tripData(), id);
    if (!member) return err(c, 404, "Not found");
    const me = c.get("userId");
    if (member.added_by_id === me) return err(c, 403, "Another traveler has to approve someone you added");
    if (member.status === "active") return c.json(familyOut(member));
    const t = now();
    // Only a still-pending row with the same address is approved, so an edit in between can't slip through.
    const res = await tripData().batch([
      tripData().prepare("UPDATE family_members SET status='active',approved_by_id=?,approved_at=?,updated_at=? WHERE id=? AND status='pending' AND invitee_email IS ?").bind(me, t, t, id, member.invitee_email),
      familyEvent(tripData(), member, "approved", me),
    ]);
    if (!res[0].meta.changes) return err(c, 409, "It changed while you were looking. Reload and try again.");
    // Now they can sign in: the invitation goes out by email. If it can't be made or sent, they stay approved and the
    // adder can pass the link on by hand (POST /family/:id/invite); `emailed` says which happened.
    const approved: FamilyRow = { ...member, status: "active", approved_by_id: me, approved_at: t, updated_at: t };
    const sent = await inviteActive(c, approved, undefined, true);
    const emailed = !(sent instanceof Response) && sent.emailed === true;
    return c.json({ ...familyOut(approved), emailed } satisfies FamilyMember & { emailed: boolean });
  });

  app.delete("/family/:id", async (c) => {
    const id = c.req.param("id");
    await ensureRoster(c.env);
    const member = await getRecord(tripData(), id);
    if (!member) return err(c, 404, "Not found");
    const me = c.get("userId");
    const mine = member.added_by_id === me;
    // Any traveler may decline a pending request; only the one who added them (or an owner) removes an approved member.
    if (!mine && !isAdmin(c) && member.status !== "pending") return err(c, 403, "Only the traveler who added them can remove them");
    const action = member.status === "pending" && !mine ? "declined" : "removed";
    // Access ends first: the invitation is withdrawn and the membership removed (by account once they have one), then the list is changed.
    const email = await emailOf(member);
    if (member.status === "active") {
      if (member.user_id) await revokeFollowerAccessById(c.env, currentTrip()!.id, member.user_id);
      else await revokeFollowerAccess(c.env, currentTrip()!.id, email);
      await reloadRoster(c.env);
    }
    // Only if they are still in the status, and at the address or account, we read (whose access was just ended); the event follows only when the row is really gone.
    const gone = { sql: "NOT EXISTS (SELECT 1 FROM family_members WHERE id=?)", binds: [id] };
    const res = await tripData().batch([
      tripData().prepare("DELETE FROM family_members WHERE id=? AND status=? AND user_id IS ? AND invitee_email IS ?").bind(id, member.status, member.user_id, member.invitee_email),
      familyEvent(tripData(), member, action, me, undefined, gone),
    ]);
    if (!res[0].meta.changes) return err(c, 409, "It changed while you were looking. Reload and try again.");
    // Again, now that the record is gone: a link being made meanwhile either finds no approval (`still`) or ends here.
    if (member.status === "active") await revokeFollowerAccess(c.env, currentTrip()!.id, email);
    return c.json({ ok: true });
  });
}
