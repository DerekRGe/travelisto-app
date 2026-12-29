/** D1 helpers: ids, timestamps, row mappers, the meta table and the triage dirty mark. */
import type { Attachment, BookingRefund, BookingReport, ChecklistTick, Expense, InboundEmail, PriceQuote } from "../src/shared/api";
import { log } from "./log";
import { named, nameOf, nameOfOrSentinel, peopleNames, storedPeople } from "./people";
import { noteWaitingWork } from "./trip-context";

export const now = () => new Date().toISOString();

export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let s = "";
  for (const b of bytes) s += (b % 36).toString(36);
  return `${prefix}-${s}`;
}

// ---------- row mappers ----------
export type Row = Record<string, unknown>;
export const checklistOut = (r: Row): ChecklistTick => ({
  item_id: r.item_id as string,
  user: nameOf(r.user_id as string),
  done: Boolean(r.done),
  updated_at: r.updated_at as string,
});

const jsonList = (v: unknown): string[] => {
  try {
    const x = JSON.parse(String(v ?? "[]"));
    return Array.isArray(x) ? x.map(String) : [];
  } catch {
    return [];
  }
};
export const jsonObject = <T,>(v: unknown): T | null => {
  if (typeof v !== "string" || !v) return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};
/** A spend as the app reads it: the payer, the adder, the split and the shares by display name (stored as account ids). */
export const expenseOut = (r: Row): Expense => {
  const { split_ids: _s, shares_by_id: _h, ...rest } = named(r, { paid_by_id: "paid_by", created_by_id: "created_by" });
  const shares = jsonObject<Record<string, number>>(r.shares_by_id);
  // The ids go out beside the names: the app compares people by id, so two members with one display name stay two (roadmap 3.16).
  return { ...(rest as unknown as Expense), split_ids: jsonList(r.split_ids), shares_by_id: shares, split: jsonList(r.split_ids).map((id) => nameOf(id)), shares: shares && Object.fromEntries(Object.entries(shares).map(([id, v]) => [nameOf(id), v])), fx: jsonObject(r.fx) };
};
/**
 * A booking with IDS in `user`, `paid_by`, `updated_by` and `travelers` ("id, id" or "all"): the form the payment logic
 * (src/shared/payments.ts) and the permission checks work in, so a rename or two people with the same name change nothing.
 * Never sent to the app: `presentBooking` turns it into what the app reads.
 */
export const bookingIds = (r: Row): BookingReport => {
  const { client_hash: _h, user_id, paid_by_id, updated_by_id, traveler_ids, ...rest } = r;
  return {
    ...(rest as unknown as BookingReport),
    user: String(user_id),
    paid_by: (paid_by_id as string | null) ?? null,
    updated_by: (updated_by_id as string | null) ?? null,
    travelers: storedPeople(traveler_ids).join(", ") || null,
    is_deposit: Boolean(r.is_deposit),
    fx: jsonObject(r.fx),
  };
};
/** The id form (`bookingIds`) turned into what the app reads: names under the old keys, the ids beside them, `travelers` as names beside `traveler_ids`. */
export function presentBooking(b: BookingReport): BookingReport {
  const ids = b.travelers ? b.travelers.split(/\s*,\s*/).filter(Boolean) : [];
  return {
    ...b,
    user: nameOfOrSentinel(b.user),
    user_id: b.user,
    paid_by: b.paid_by ? nameOfOrSentinel(b.paid_by) : null,
    paid_by_id: b.paid_by ?? null,
    updated_by: b.updated_by ? nameOfOrSentinel(b.updated_by) : null,
    updated_by_id: b.updated_by ?? null,
    travelers: peopleNames(ids),
    traveler_ids: ids.length ? ids : null,
  };
}
/** A booking as the app reads it (a stored row): the reporter, payer and editor by name with their ids beside them, who it covers by name. */
export const bookingOut = (r: Row): BookingReport => presentBooking(bookingIds(r));
export const refundOut = (r: Row): BookingRefund => named(r, { user_id: "user", updated_by_id: "updated_by" }) as unknown as BookingRefund;
export const quoteOut = (r: Row): PriceQuote => ({ ...(named(r, { user_id: "user" }) as unknown as PriceQuote), fx: jsonObject(r.fx) });
export const emailOut = (r: Row): InboundEmail => ({ ...(named(r, { user_id: "user" }) as unknown as InboundEmail), attachments: jsonList(r.attachments) });
/** A ticket or booking file as the app reads it: who added it by name, with their id beside it. */
export const attachmentOut = (r: Row): Attachment => named(r, { user_id: "user" }) as unknown as Attachment;

export async function all<T>(db: D1Database, sql: string, ...binds: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...binds).all<T>();
  return r.results;
}

export async function getMeta(db: D1Database, key: string): Promise<string | null> {
  try {
    const r = await db.prepare("SELECT value FROM meta WHERE key=?").bind(key).first<{ value: string }>();
    return r?.value ?? null;
  } catch (e) {
    // Every migration (0001–0016) is applied before code deploys (docs/hosting/self-hosting.md, Upgrading), so a failure here is a
    // real database fault: report it rather than read it as "no value" (no lock, never synced).
    log.error("db.read_failed", e, { part: "meta" });
    throw e;
  }
}
export const metaStmt = (db: D1Database, key: string, value: string) =>
  db
    .prepare("INSERT INTO meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")
    .bind(key, value, now());
export async function setMeta(db: D1Database, key: string, value: string) {
  await metaStmt(db, key, value).run();
}

/**
 * Something triage should pick up just happened. Never fails the request that called it: the change itself
 * is already saved, so failing now would only make the app retry (or report) a change that succeeded. A
 * missed mark is caught up by the next one, and the cron also retries items left in `triaging`.
 */
export async function markDirty(db: D1Database) {
  try {
    await setMeta(db, "triage_dirty_at", now());
    noteWaitingWork();
  } catch (e) {
    log.error("db.write_failed", e, { part: "triage_dirty" });
  }
}
