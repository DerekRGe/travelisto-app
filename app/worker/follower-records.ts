/**
 * The follower record (the per-trip `family_members` and `family_events` tables, migration 0061) and how it meets the roster.
 *
 * A follower is on the list BEFORE they have an account: a traveler adds them, another approves, an invitation is emailed, they accept.
 * So until then the record holds INVITATION DATA: the address they will sign in with, the name they will get and the language they
 * chose (`invitee_*`). Once the person has joined, the record points at their account (`user_id`), the invitee_* columns are
 * NULL, and the roster owns their name and address: a rename is the roster's, and an address is read from it, never stored again.
 * Who added them, who approved them and who did what are account ids like everywhere else (worker/people.ts).
 *
 * A record is "settled" the first time the Worker sees its address among the trip's members (listing the family, touching the record, or
 * the follower's own first request): one batch sets `user_id`, clears the invitation data and moves the language into the account's
 * preferences. Nothing else changes, so settling twice is the same as once.
 */
import type { FamilyEvent, FamilyMember, Lang } from "../src/shared/api";
import { rosterNow } from "./accounts";
import { nameOfOrSentinel } from "./people";
import { tripData } from "./trip-context";

export interface FamilyRow {
  id: string;
  user_id: string | null;
  invitee_email: string | null;
  invitee_name: string | null;
  invitee_lang: Lang | null;
  status: "pending" | "active";
  added_by_id: string;
  approved_by_id: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}
export const FAMILY_COLS = "SELECT id,user_id,invitee_email,invitee_name,invitee_lang,status,added_by_id,approved_by_id,approved_at,created_at,updated_at FROM family_members";

/** The batch that settles one record against the account that now has its address. */
const settleStatements = (row: Pick<FamilyRow, "id">, userId: string, now: string) => [
  tripData().prepare("INSERT OR IGNORE INTO user_prefs (user_id,lang,updated_at) SELECT ?,invitee_lang,? FROM family_members WHERE id=? AND invitee_lang IS NOT NULL").bind(userId, now, row.id),
  tripData().prepare("UPDATE family_events SET subject_id=?, invitee_email=NULL, invitee_name=NULL WHERE member_id=? AND subject_id IS NULL").bind(userId, row.id),
  tripData().prepare("UPDATE family_members SET user_id=?, invitee_email=NULL, invitee_name=NULL, invitee_lang=NULL WHERE id=? AND user_id IS NULL").bind(userId, row.id),
];

/** The record, settled if its address now belongs to a member of the trip. */
export async function settleRecord(row: FamilyRow): Promise<FamilyRow> {
  if (row.user_id || !row.invitee_email) return row;
  const member = rosterNow().byEmail.get(row.invitee_email.toLowerCase());
  if (!member) return row;
  await tripData().batch(settleStatements(row, member.userId, new Date().toISOString()));
  return { ...row, user_id: member.userId, invitee_email: null, invitee_name: null, invitee_lang: null };
}

/** At a follower's own first request: their record (found by the address they signed in with) learns the account, and their language is theirs. */
export async function settleByEmail(email: string): Promise<void> {
  const row = await tripData().prepare(`${FAMILY_COLS} WHERE invitee_email=?`).bind(email.trim().toLowerCase()).first<FamilyRow>();
  if (row) await settleRecord(row);
}

/** The person a record is about, as the roster knows them: name and address of an account, else the invitation data. */
function whoIs(userId: string | null, email: string | null, name: string | null) {
  const p = userId ? rosterNow().people.get(userId) : undefined;
  return { email: p?.email ?? email ?? "", name: p?.name ?? name ?? (userId ? nameOfOrSentinel(userId) : "") };
}

/** A record as the app reads it: names and the address resolved (from the roster once there is an account), with the ids beside them. */
export function familyOut(row: FamilyRow): FamilyMember {
  const w = whoIs(row.user_id, row.invitee_email, row.invitee_name);
  return {
    id: row.id,
    email: w.email,
    name: w.name,
    status: row.status,
    added_by: nameOfOrSentinel(row.added_by_id),
    added_by_id: row.added_by_id,
    approved_by: row.approved_by_id ? nameOfOrSentinel(row.approved_by_id) : null,
    approved_by_id: row.approved_by_id,
    approved_at: row.approved_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    user_id: row.user_id,
  };
}

export interface FamilyEventRow {
  id: string;
  member_id: string;
  subject_id: string | null;
  invitee_email: string | null;
  invitee_name: string | null;
  action: FamilyEvent["action"];
  by_user_id: string;
  detail: string | null;
  at: string;
}
export const familyEventOut = (e: FamilyEventRow): FamilyEvent => {
  const w = whoIs(e.subject_id, e.invitee_email, e.invitee_name);
  return { id: e.id, member_id: e.member_id, email: w.email, name: w.name, action: e.action, by_user: nameOfOrSentinel(e.by_user_id), by_user_id: e.by_user_id, subject_id: e.subject_id, detail: e.detail, at: e.at };
};
