/** Bookings: create (idempotent), correct, cancel and replace (M1). */
import { z } from "zod";
import { type BookingRefund, type BookingReport, REFUND_OVER_LIMIT_ERROR, REFUND_STATUSES } from "../src/shared/api";
import { lockFx, toLocal } from "../src/shared/fx";
import { isValidTimeZone, zonedTimeToUtc } from "../src/shared/deadline";
import { type CanonicalPayment, canonicalPayments, isInferredSharedPayment, mayCorrectPaymentMoney, payerOf, paymentsByReport } from "../src/shared/payments";
import { itemDateOf, loadTargetCatalog, requireKnownTarget } from "./catalog";
import { addDays } from "../src/shared/deadline";
import { all, bookingIds, bookingOut, markDirty, newId, now, presentBooking, refundOut, type Row } from "./db";
import type { App, Ctx, Env } from "./env";
import { registerOwnerRoutes } from "./owners";
import { registerBookingPartyRoutes } from "./booking-parties";
import { asBookingList } from "../src/shared/plan/people";
import { asPersonId, EVERYONE, GHOST_PREFIX, nameOf, type PersonId, resolveMember, resolvePeople, resolvePerson, storedPeople, travelerIds } from "./people";
import { rosterNow } from "./accounts";
import { tripToday, fxFor } from "./fx";
import { chargedFields, checkCharged, err, isoDate, parse, targetId } from "./http";
import { enterableCurrencyField } from "../src/shared/trip-settings";
import { tripData } from "./trip-context";

export const bookingFields = z.object({
    target_id: targetId,
    provider: z.string().trim().max(200).optional(),
    confirmation_ref: z.string().trim().max(200).optional(),
    cost: z.number().finite().nonnegative().max(10_000_000).optional(),
    is_deposit: z.boolean().optional(),
    total_cost: z.number().finite().nonnegative().max(10_000_000).optional(),
    currency: enterableCurrencyField.optional(),
    notes: z.string().trim().max(5000).optional(),
    paid_on: isoDate.optional(),
    cancel_by: isoDate.optional(),
    /** Exact cutoff time on cancel_by ("18:00"), in cancel_tz. Leave both out when only the date is known. */
    cancel_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM, 24-hour").optional(),
    cancel_tz: z.string().trim().max(64).refine(isValidTimeZone, "an IANA time zone, e.g. Europe/Lisbon").optional(),
    cancel_policy: z.string().trim().max(500).optional(),
    /**
     * Who it covers: names or ids, comma separated ("Casey", "Blair, Casey"), or "all". Left out = everyone the item is for.
     * `traveler_ids` says the same as a list of account ids (what the app sends); when both are given the list wins.
     */
    travelers: z.string().trim().max(200).optional(),
    traveler_ids: z.array(z.string().trim().min(1).max(100)).max(40).optional(),
    /** The app's idempotency key: a retried create with the same key returns the first booking. */
    client_key: z.string().trim().min(8).max(100).regex(/^[\w.:-]+$/, "letters, digits, . : _ - only").optional(),
    /** Links reports of one real payment, or keeps two that look alike apart (src/shared/payments.ts). */
    payment_id: z.string().trim().min(1).max(100).regex(/^[\w.:-]+$/, "letters, digits, . : _ - only").optional(),
    /**
     * Who paid (a traveler: their account id, or for one release their name), when it wasn't the person reporting it:
     * "the trip owner booked it on Blair's card". Checked against the travelers by paidByError. Left out = the reporter (an edit keeps the stored payer).
     */
    paid_by: z.string().trim().min(1).max(100).optional(),
    /**
     * When the money still to pay falls due (src/shared/to-pay.ts), when it isn't the item's own day: "Booking.com
     * charges the card on 5 Feb". Kept only while there's a balance (a deposit with a known total, or pay later).
     * Omitted on an edit = keep; null = the item's day. Checked against the item's day by dueOnError.
     */
    due_on: isoDate.nullable().optional(),
    ...chargedFields,
});
export const bookingBody = bookingFields
  .superRefine((value, ctx) => {
    checkCharged(value, ctx);
    if (value.charged_amount !== undefined && value.cost === undefined)
      ctx.addIssue({ code: "custom", path: ["charged_amount"], message: "add the cost before what the card charged" });
    if (!value.provider && !value.confirmation_ref) {
      ctx.addIssue({ code: "custom", path: ["provider"], message: "provider or confirmation_ref is required" });
    }
    if ((value.cost === undefined) !== (value.currency === undefined)) {
      ctx.addIssue({ code: "custom", path: ["currency"], message: "cost and currency must be provided together" });
    }
    if (value.is_deposit && value.cost === undefined) ctx.addIssue({ code: "custom", path: ["cost"], message: "a deposit needs the amount paid" });
    if (value.total_cost !== undefined && (value.cost === undefined || !value.currency || !value.is_deposit))
      ctx.addIssue({ code: "custom", path: ["total_cost"], message: "total_cost needs a deposit, paid cost and currency" });
    if (value.total_cost !== undefined && value.cost !== undefined && value.total_cost < value.cost)
      ctx.addIssue({ code: "custom", path: ["total_cost"], message: "total_cost cannot be less than the amount paid" });
    // M10: a cutoff time needs its date and zone (we never guess either).
    if (value.cancel_time !== undefined && !value.cancel_by) ctx.addIssue({ code: "custom", path: ["cancel_time"], message: "cancel_time needs cancel_by" });
    if ((value.cancel_time === undefined) !== (value.cancel_tz === undefined))
      ctx.addIssue({ code: "custom", path: ["cancel_tz"], message: "cancel_time and cancel_tz must be provided together" });
  });

export type BookingInput = z.infer<typeof bookingBody>;

/** Why `paid_by` can't be stored (it must be a traveler of this trip, by id or name), or undefined when it's fine or left out. */
export function paidByError(_env: Env, d: Pick<BookingInput, "paid_by">): string | undefined {
  if (d.paid_by === undefined || resolveMember(d.paid_by, { travelersOnly: true })) return;
  return `paid_by must be one of the travelers (${rosterNow().members.filter((m) => m.role !== "follower").map((m) => m.name).join(", ")})`;
}

/**
 * Why `due_on` can't be stored, or undefined. It must fall at most a day after the item's own day (a hotel can bill at
 * check-out) and at most a year before it: a charge date, not a typo.
 */
export async function dueOnError(c: Ctx, d: Pick<BookingInput, "due_on" | "target_id">): Promise<string | undefined> {
  if (!d.due_on) return;
  const day = await itemDateOf(c, d.target_id);
  if (!day) return;
  if (d.due_on > addDays(day, 1)) return `due_on can't be after the item's day (${day}) by more than a day`;
  if (d.due_on < addDays(day, -366)) return `due_on can't be more than a year before the item's day (${day})`;
}

/** The stored paid_by: NULL when the reporter paid, so "NULL = the reporter" holds for every row. */
const storedPayer = (paidBy: string | null | undefined, reporter: PersonId): PersonId | null => {
  if (!paidBy?.trim()) return null;
  const id = resolvePerson(paidBy) ?? asPersonId(`${GHOST_PREFIX}${paidBy.trim()}`);
  return id === reporter ? null : id;
};
/** A booking's `travelers` in the form it is stored in: a JSON array of ids ("all" stays), or NULL for nobody named. */
const travelersJson = (travelers: string | null | undefined): string | null => {
  const ids = travelers ? travelers.split(/\s*,\s*/).filter(Boolean) : [];
  return ids.length ? JSON.stringify(ids) : null;
};

/**
 * Bookings live only in D1 (the repo keeps no copy). The rate locks to the day it was paid, so a later
 * rate never re-converts it. Returns the statement so callers can run it alone or inside a batch.
 */
export async function prepareBooking(
  env: Env,
  d: BookingInput,
  user: PersonId,
  opts: { id?: string; createdAt?: string; supersedes?: string; clientHash?: string; guard?: Guard; /** a forwarded email it is read from: inserted only while that email still waits */ waitingEmail?: string; /** payer when `d` names none (a replacement keeps the old one's) */ defaultPayer?: string } = {},
): Promise<{ b: BookingReport; stmt: D1PreparedStatement }> {
  // `b` is the booking in its ID form (bookingIds): `user`, `paid_by` and `travelers` hold account ids. `presentBooking` turns it into what the app reads.
  const paidOn = d.paid_on ?? tripToday();
  const locked = d.cost !== undefined && d.currency ? lockFx(await fxFor(env, paidOn), d.cost, d.currency, d) : null;
  const b: BookingReport = {
    id: opts.id ?? newId("bk"),
    target_id: d.target_id,
    user,
    provider: d.provider ?? null,
    confirmation_ref: d.confirmation_ref ?? null,
    cost: d.cost ?? null,
    is_deposit: Boolean(d.is_deposit),
    total_cost: d.is_deposit ? (d.total_cost ?? null) : null,
    currency: d.currency ?? null,
    notes: d.notes ?? null,
    created_at: opts.createdAt ?? now(),
    synced_at: null,
    paid_on: paidOn,
    cost_local: locked?.local ?? null,
    fx: locked?.fx ?? null,
    charged_amount: d.charged_amount ?? null,
    charged_currency: d.charged_currency ?? null,
    cancel_by: d.cancel_by ?? null,
    cancel_at: d.cancel_by && d.cancel_time && d.cancel_tz ? zonedTimeToUtc(d.cancel_by, d.cancel_time, d.cancel_tz) : null,
    cancel_tz: d.cancel_by && d.cancel_time && d.cancel_tz ? d.cancel_tz : null,
    cancel_policy: d.cancel_policy || null,
    travelers: resolvePeople(d.traveler_ids ?? d.travelers).join(", ") || null,
    status: "active",
    version: 0,
    supersedes: opts.supersedes ?? null,
    client_key: d.client_key ?? null,
    payment_id: d.payment_id ?? null,
    paid_by: storedPayer(d.paid_by ?? opts.defaultPayer, user),
    // Only while something is still to pay: a paid booking has no due day.
    due_on: d.is_deposit && d.total_cost != null && d.total_cost > (d.cost ?? 0) ? (d.due_on ?? null) : null,
  };
  // ON CONFLICT DO NOTHING: a retried create with the same (user, client_key) inserts nothing (see insertBooking).
  // With a guard (replacing a booking), it inserts only while the booking it replaces is unchanged and active.
  // With a waiting email, only while nobody has dealt with that email (roadmap G.11: an owner may finish it by hand meanwhile).
  const g = opts.guard ? guardSql(opts.guard) : opts.waitingEmail ? { sql: "EXISTS (SELECT 1 FROM inbound_emails WHERE id=? AND synced_at IS NULL)", binds: [opts.waitingEmail] } : undefined;
  const stmt = tripData().prepare(
    `INSERT INTO booking_reports (id,target_id,user_id,provider,confirmation_ref,cost,currency,notes,created_at,synced_at,paid_on,cost_local,fx,charged_amount,charged_currency,cancel_by,cancel_policy,traveler_ids,supersedes,client_key,cancel_at,cancel_tz,client_hash,is_deposit,total_cost,payment_id,paid_by_id,due_on)
     SELECT ?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${g ? g.sql : "1"} ON CONFLICT DO NOTHING`,
  ).bind(b.id, b.target_id, b.user, b.provider, b.confirmation_ref, b.cost, b.currency, b.notes, b.created_at,
    b.paid_on, b.cost_local, b.fx ? JSON.stringify(b.fx) : null, b.charged_amount, b.charged_currency, b.cancel_by, b.cancel_policy, travelersJson(b.travelers),
    b.supersedes, b.client_key, b.cancel_at, b.cancel_tz, opts.clientHash ?? null, Number(b.is_deposit), b.total_cost, b.payment_id, b.paid_by, b.due_on, ...(g ? g.binds : []));
  return { b, stmt };
}

/** "This booking is still active and unchanged since we read it": every change bumps `version`. */
interface Guard {
  id: string;
  version: number;
  noRefunds?: string[];
  paymentSnapshot?: PaymentSnapshot;
  insertedReport?: string;
}
interface PaymentSnapshot { count: number; versions: number }
// Booking rows are never deleted: inserts change count, and every lifecycle/identity/amount edit
// increments version. Together these detect membership or pricing changes since canonicalization.
const snapshotSql = `(SELECT COUNT(*) FROM booking_reports)=? AND (SELECT COALESCE(SUM(COALESCE(version,0)),0) FROM booking_reports)=?`;
const snapshotBinds = (s: PaymentSnapshot) => [s.count, s.versions];
const guardSql = (g: Guard) => ({
  sql: `EXISTS (SELECT 1 FROM booking_reports WHERE id=? AND status='active' AND version=?)${g.noRefunds?.length ? ` AND NOT EXISTS (SELECT 1 FROM booking_refunds WHERE booking_id IN (${g.noRefunds.map(() => "?").join(",")}))` : ""}${g.paymentSnapshot ? ` AND ${snapshotSql}` : ""}${g.insertedReport ? " AND EXISTS (SELECT 1 FROM booking_reports WHERE id=?)" : ""}`,
  binds: [g.id, g.version, ...(g.noRefunds ?? []), ...(g.paymentSnapshot ? snapshotBinds(g.paymentSnapshot) : []), ...(g.insertedReport ? [g.insertedReport] : [])],
});

/** Same request body → same hash, so a retried create can tell a true retry from changed details. */
async function bookingHash(d: BookingInput): Promise<string> {
  const { client_key: _k, ...rest } = d;
  const canon = JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined).sort(([a], [z]) => a.localeCompare(z))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canon));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** The booking an earlier create with this key made, if any. */
const bookingByKey = (db: D1Database, user: PersonId, key: string) =>
  db.prepare("SELECT * FROM booking_reports WHERE user_id=? AND client_key=?").bind(user, key).first<Row>();

/**
 * Inserts a booking, idempotently when it has a client_key: a repeat returns the first booking
 * (`fresh: false`), and a key reused for a different item is a conflict. `extra` statements run in
 * the same batch.
 */
export async function insertBooking(
  c: Ctx,
  d: BookingInput,
  user: PersonId,
  opts: { supersedes?: string; guard?: Guard; extra?: (b: BookingReport) => D1PreparedStatement[]; defaultPayer?: string } = {},
): Promise<{ b: BookingReport; fresh: boolean } | Response> {
  const badPayer = paidByError(c.env, d);
  if (badPayer) return err(c, 400, badPayer);
  const badDue = await dueOnError(c, d);
  if (badDue) return err(c, 400, badDue);
  const hash = d.client_key ? await bookingHash(d) : undefined;
  const replay = async () => {
    const row = d.client_key ? await bookingByKey(tripData(), user, d.client_key) : null;
    if (!row) return undefined;
    if (row.target_id !== d.target_id || (row.supersedes ?? null) !== (opts.supersedes ?? null) || (row.client_hash && row.client_hash !== hash))
      return err(c, 409, "That booking was already saved with different details: edit it instead");
    return { b: bookingOut(row), fresh: false };
  };
  const first = await replay();
  if (first) return first;
  const linkError = await validatePaymentLink(c, d, Boolean(opts.supersedes), user);
  if (linkError) return linkError;
  const { b, stmt } = await prepareBooking(c.env, d, user, { supersedes: opts.supersedes, clientHash: hash, guard: opts.guard, defaultPayer: opts.defaultPayer });
  // One batch (atomic): the booking and whatever goes with it (marking the replaced one) land together.
  // Extras must be guarded the same way, so they do nothing when the insert did nothing.
  const [res] = await tripData().batch([stmt, ...(opts.extra?.(b) ?? [])]);
  if (!res.meta.changes) {
    // Lost a race with the same retry: hand back the winner. Otherwise the replaced booking changed under us.
    const again = await replay();
    if (again) return again;
    return err(c, 409, opts.guard ? "This booking was changed or replaced meanwhile" : "Booking already exists");
  }
  return { b: presentBooking(b), fresh: true };
}

// ---------- correcting, cancelling and replacing a booking (M1) ----------
/**
 * Whoever reported it, whoever paid for it (paid_by), or anyone it names. A booking that names nobody
 * (or "all") may be changed by any traveler: the worker doesn't know who the item is for, so it doesn't narrow it to them.
 */
function mayChangeBooking(row: Row, userId: PersonId): boolean {
  if (row.user_id === userId || row.paid_by_id === userId) return true;
  const ids = storedPeople(row.traveler_ids);
  return !ids.length || ids.includes(EVERYONE) || ids.includes(userId);
}

interface ChangeOpts {
  /** triage (bearer token) acts for whoever the trip owner names */
  trusted?: boolean;
  /** the confirmation number the change came with; must match the booking's */
  matchRef?: string;
}

/** The active booking `id` that `user` may change, or the error response. */
async function changeableBooking(c: Ctx, id: string, user: PersonId, opts: ChangeOpts = {}): Promise<Row | Response> {
  const row = await tripData().prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Row>();
  if (!row) return err(c, 404, "Not found");
  // Triage acting on an email: the email's confirmation number must be this booking's ("none" when it has none).
  if (opts.matchRef !== undefined) {
    const have = String(row.confirmation_ref ?? "").trim().toUpperCase() || "NONE";
    if (opts.matchRef.trim().toUpperCase() !== have) return err(c, 409, "confirmation_ref doesn't match this booking");
  }
  // Triage (bearer token) acts for whoever the trip owner names; travelers need to be on the booking.
  if (!opts.trusted && !mayChangeBooking(row, user)) return err(c, 403, "Only the person who reported it, who paid for it, or someone it covers, can change it");
  if ((row.status ?? "active") !== "active") return err(c, 409, `This booking is already ${row.status}`);
  return row;
}

/** The audit row, written only if the guard still holds (same batch as the change it records). */
const bookingEvent = (db: D1Database, before: Row, action: "edited" | "cancelled" | "superseded", by: PersonId, detail?: string | null, guard?: Guard) => {
  const g = guardSql(guard ?? versionOf(before));
  return db
    .prepare(`INSERT INTO booking_events (id,booking_id,action,by_user_id,before,detail,at) SELECT ?,?,?,?,?,?,? WHERE ${g.sql}`)
    .bind(newId("be"), before.id, action, by, JSON.stringify(before), detail ?? null, now(), ...g.binds);
};
/** A booking in its id form as the audit row keeps it: the stored column names, like the raw row the other audit rows hold. */
const snapshotOf = (r: BookingReport): Row => {
  const { user, paid_by, updated_by, travelers, ...rest } = r;
  return { ...rest, user_id: user, paid_by_id: paid_by ?? null, updated_by_id: updated_by ?? null, traveler_ids: travelers ? travelers.split(/\s*,\s*/).filter(Boolean) : null };
};
const versionOf = (row: Row): Guard => ({ id: String(row.id), version: Number(row.version ?? 0) });

export const statusNote = z.object({ note: z.string().trim().max(500).optional() });

/** Corrects a booking in place (same id, who reported it and when). The old version goes to booking_events. */
async function editBooking(c: Ctx, id: string, d: BookingInput, user: PersonId, expected?: number) {
  const row = await changeableBooking(c, id, user);
  if (row instanceof Response) return row;
  // Optimistic check: the app sends the version it showed; a booking changed since then isn't overwritten.
  if (expected !== undefined && expected !== Number(row.version ?? 0)) return err(c, 409, "This booking was changed meanwhile: reload it");
  const badPayer = paidByError(c.env, d);
  if (badPayer) return err(c, 400, badPayer);
  // Policy is not exposed by the edit form. Omission preserves it; an explicit empty string clears it.
  // Likewise who paid: omitted keeps it, and the reporter's own name clears it (storedPayer).
  const input: BookingInput = {
    ...d,
    cancel_policy: d.cancel_policy === undefined ? String(row.cancel_policy ?? "") : d.cancel_policy,
    payment_id: d.payment_id ?? ((row.payment_id as string | null) ?? undefined),
    paid_by: d.paid_by ?? ((row.paid_by_id as string | null) ?? undefined),
    due_on: d.due_on === undefined ? ((row.due_on as string | null) ?? undefined) : d.due_on,
  };
  const badDue = await dueOnError(c, input);
  if (badDue) return err(c, 400, badDue);
  // An app version from before deposits sends no is_deposit: keep the stored deposit and its total,
  // as long as they still fit the edited cost (a deposit needs an amount; a total is in the same currency and not below it).
  if (d.is_deposit === undefined && Number(row.is_deposit ?? 0) === 1 && d.cost !== undefined) {
    input.is_deposit = true;
    const total = row.total_cost == null ? undefined : Number(row.total_cost);
    input.total_cost = d.total_cost ?? (total !== undefined && total >= d.cost && d.currency === row.currency ? total : undefined);
  }
  const { b } = await prepareBooking(c.env, input, asPersonId(String(row.user_id)), { id, createdAt: String(row.created_at), supersedes: (row.supersedes as string) ?? undefined });
  const before = bookingIds(row);
  const moneyFields = ["cost", "currency", "paid_on", "charged_amount", "charged_currency"] as const;
  const moneyChanged = moneyFields.some((field) => (b[field] ?? null) !== (before[field] ?? null));
  if (!moneyChanged) {
    b.cost_local = before.cost_local;
    b.fx = before.fx;
  }
  // Compare the resulting row, including fields cleared by omission. Coverage and ticket identity can
  // detach legacy reports too, so refunded financial history freezes those fields as well as money.
  const financialFields = ["cost", "currency", "paid_on", "charged_amount", "charged_currency", "payment_id", "provider", "confirmation_ref", "travelers", "target_id", "is_deposit"] as const;
  const financialChange = financialFields.some((field) => (b[field] ?? null) !== (before[field] ?? null));
  const editGuard = versionOf(row);
  const keptIdentity = (input.payment_id ?? null) === (row.payment_id ?? null);
  // A payment has one payer: changing who paid on one report changes it on every report of that payment
  // (closed ones too), so a replacement chain or a ticket reported per leg stays one payment and moves whole.
  const payerChanged = payerOf(b) !== payerOf(before);
  const payment = financialChange || payerChanged ? await paymentOf(c, id, editGuard) : undefined;
  const followers = payerChanged && keptIdentity ? (payment?.reports ?? []).filter((r) => r.id !== id && payerOf(r) !== payerOf(b)) : [];
  if (financialChange) {
    if (payment && payment.received_local + payment.pending_local > 0) return err(c, 409, "Reconcile this payment's refunds before changing its money or payment identity");
    const groupingFields = ["provider", "confirmation_ref", "travelers", "target_id", "is_deposit"] as const;
    if (payment && keptIdentity && isInferredSharedPayment(payment) && groupingFields.some((field) => (b[field] ?? null) !== (before[field] ?? null)))
      return err(c, 409, "Keeping this shared legacy payment requires unchanged ticket, coverage and deposit details; explicitly choose a new or existing payment to regroup it");
    if (payment && moneyChanged && keptIdentity && !mayCorrectPaymentMoney(payment, id))
      return err(c, 409, "This report repeats a shared payment: correct its original report or reconcile the historical reports; choose New payment only for additional money");
    if (payment) editGuard.noRefunds = payment.reports.map((r) => r.id);
    const invalidLink = await validatePaymentLink(c, input, input.payment_id === row.payment_id, asPersonId(String(row.user_id)));
    if (invalidLink) return invalidLink;
  }
  const at = now();
  const g = guardSql(editGuard);
  // The other reports follow only once this edit landed (its new version and stamp), in the same batch.
  const landed = { sql: "EXISTS (SELECT 1 FROM booking_reports WHERE id=? AND version=? AND updated_at=?)", binds: [id, Number(row.version ?? 0) + 1, at] };
  const follow = followers.length
    ? [
        ...followers.map((r) =>
          tripData().prepare(`INSERT INTO booking_events (id,booking_id,action,by_user_id,before,detail,at) SELECT ?,?,'edited',?,?,?,? WHERE ${landed.sql}`)
            .bind(newId("be"), r.id, user, JSON.stringify(snapshotOf(r)), `paid_by follows ${id}`, at, ...landed.binds),
        ),
        tripData().prepare(
          `UPDATE booking_reports SET paid_by_id=CASE WHEN user_id=? THEN NULL ELSE ? END, updated_at=?, updated_by_id=?, version=version+1
           WHERE id IN (${followers.map(() => "?").join(",")}) AND ${landed.sql}`,
        ).bind(payerOf(b), payerOf(b), at, user, ...followers.map((r) => r.id), ...landed.binds),
      ]
    : [];
  const [, upd] = await tripData().batch([
    bookingEvent(tripData(), row, "edited", user, undefined, editGuard),
    // synced_at back to NULL: triage looks at it again to line the plan up with the change.
    tripData().prepare(
      `UPDATE booking_reports SET target_id=?, provider=?, confirmation_ref=?, cost=?, currency=?, notes=?, paid_on=?, cost_local=?, fx=?,
         charged_amount=?, charged_currency=?, cancel_by=?, cancel_at=?, cancel_tz=?, cancel_policy=?, traveler_ids=?, is_deposit=?, total_cost=?, payment_id=?, paid_by_id=?, due_on=?, synced_at=NULL, updated_at=?, updated_by_id=?, version=version+1
       WHERE id=? AND ${g.sql}`,
    ).bind(b.target_id, b.provider, b.confirmation_ref, b.cost, b.currency, b.notes, b.paid_on, b.cost_local, b.fx ? JSON.stringify(b.fx) : null,
      b.charged_amount, b.charged_currency, b.cancel_by, b.cancel_at, b.cancel_tz, b.cancel_policy, travelersJson(b.travelers), Number(b.is_deposit), b.total_cost, b.payment_id, b.paid_by, b.due_on, at, user, id, ...g.binds),
    ...follow,
  ]);
  if (!upd.meta.changes) return err(c, 409, "This booking was changed or cancelled meanwhile");
  await markDirty(tripData());
  const out = await tripData().prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Row>();
  return c.json(bookingOut(out!));
}

export async function cancelBooking(c: Ctx, id: string, note: string | undefined, user: PersonId, opts: ChangeOpts = {}) {
  const row = await changeableBooking(c, id, user, opts);
  if (row instanceof Response) return row;
  const g = guardSql(versionOf(row));
  const [, upd] = await tripData().batch([
    bookingEvent(tripData(), row, "cancelled", user, note),
    tripData().prepare(`UPDATE booking_reports SET status='cancelled', status_note=?, synced_at=NULL, updated_at=?, updated_by_id=?, version=version+1 WHERE id=? AND ${g.sql}`).bind(
      note || null, now(), user, id, ...g.binds,
    ),
  ]);
  if (!upd.meta.changes) return err(c, 409, "This booking was changed or cancelled meanwhile");
  await markDirty(tripData());
  const out = await tripData().prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Row>();
  return c.json(bookingOut(out!));
}

export const supersedeBody = z.object({ booking: bookingBody, note: z.string().trim().max(500).optional() });

/** Replaces a booking with a new one (rebooked, new ticket): the old one is kept as `superseded`. */
export async function supersedeBooking(c: Ctx, id: string, d: z.infer<typeof supersedeBody>, user: PersonId, bookedBy?: PersonId, opts: ChangeOpts = {}) {
  // A retried replace (same client_key) returns the replacement it already made.
  if (d.booking.client_key) {
    const prior = await bookingByKey(tripData(), bookedBy ?? user, d.booking.client_key);
    if (prior && prior.supersedes === id) {
      // Same rule as a create: a retry with other details is a conflict, not the old replacement.
      if (prior.target_id !== d.booking.target_id || (prior.client_hash && prior.client_hash !== (await bookingHash(d.booking))))
        return err(c, 409, "That booking was already saved with different details: edit it instead");
      return c.json(bookingOut(prior), 200);
    }
  }
  const row = await changeableBooking(c, id, user, opts);
  if (row instanceof Response) return row;
  const unknown = await requireKnownTarget(c, d.booking.target_id, "items");
  if (unknown) return unknown;
  // Insert, audit and mark the old one, all guarded on the old booking being unchanged: a racing
  // replace, edit or cancel makes this one a no-op (409) instead of a second active booking.
  const guard = versionOf(row);
  if (d.booking.payment_id && d.booking.payment_id === row.payment_id && (d.booking.cost !== row.cost || d.booking.currency !== row.currency)) {
    const payment = await paymentOf(c, id, guard);
    if (payment && payment.received_local + payment.pending_local > 0) return err(c, 409, "Reconcile this payment's refunds before correcting its money");
    if (payment) guard.noRefunds = payment.reports.map((r) => r.id);
  }
  const out = await insertBooking(c, d.booking, bookedBy ?? user, {
    supersedes: id,
    guard,
    // A replacement names no payer: whoever paid for the booking it replaces paid for this one too.
    defaultPayer: payerOf(bookingIds(row)),
    extra: (b) => {
      // The insert changes the global booking stamp itself. After it, require this exact new row,
      // rather than the pre-insert stamp, so a rejected insert cannot audit or supersede the old row.
      const committedGuard = { ...guard, paymentSnapshot: undefined, insertedReport: b.id };
      const g = guardSql(committedGuard);
      return [
        bookingEvent(tripData(), row, "superseded", user, d.note ? `${b.id}: ${d.note}` : b.id, committedGuard),
        tripData().prepare(`UPDATE booking_reports SET status='superseded', status_note=?, synced_at=NULL, updated_at=?, updated_by_id=?, version=version+1 WHERE id=? AND ${g.sql}`).bind(
          d.note || null, now(), user, id, ...g.binds,
        ),
      ];
    },
  });
  if (out instanceof Response) return out;
  await markDirty(tripData());
  return c.json(out.b, out.fresh ? 201 : 200);
}

// ---------- refunds on cancelled and replaced bookings (F08) ----------
const refundFields = z.object({
  status: z.enum(REFUND_STATUSES),
  amount: z.number().finite().positive().max(10_000_000),
  currency: enterableCurrencyField,
  fee: z.number().finite().nonnegative().max(10_000_000).optional(),
  refunded_on: isoDate.optional(),
  note: z.string().trim().max(500).optional(),
  client_key: z.string().trim().min(8).max(100).regex(/^[\w.:-]+$/, "letters, digits, . : _ - only").optional(),
});
const refundPatch = z.object({ status: z.enum(REFUND_STATUSES), refunded_on: isoDate.optional() });

/**
 * The refund in the trip currency (LOCAL_CURRENCY) at the payment's own locked rate, so a full refund nets to exactly zero. Undefined
 * when the payment has no local value or its lock has no rate for the refund's currency (Q.3: unavailable; the route refuses it).
 */
function refundLocal(payment: CanonicalPayment, amount: number, currency: string): number | undefined {
  if (payment.local == null) return undefined;
  if (currency === payment.currency && (payment.amount ?? 0) > 0) return Math.round((amount / (payment.amount as number)) * payment.local * 100) / 100;
  const local = payment.fx ? toLocal(amount, currency, payment.fx) : undefined;
  return local === undefined ? undefined : Math.round(local * 100) / 100;
}

/** The payment this report belongs to (src/shared/payments.ts), the same one Budget and Spend see. */
async function paymentState(c: Ctx): Promise<{ payments: CanonicalPayment[]; snapshot: PaymentSnapshot }> {
  const [rows, refunds, catalog] = await Promise.all([
    all<Row>(tripData(), `SELECT * FROM booking_reports`),
    all<Row>(tripData(), "SELECT * FROM booking_refunds"),
    loadTargetCatalog(c.env, new URL(c.req.url).origin),
  ]);
  return {
    // In the ID form: who paid and who is covered are account ids, and a leg's travelers are ids in the plan (src/shared/plan/people.ts), listed the way a booking lists them.
    payments: canonicalPayments(rows.map(bookingIds), refunds.map((r) => ({ ...(r as unknown as BookingRefund) })), {
      everyone: travelerIds(),
      leg: (leg) => {
        const l = catalog.legs.get(leg);
        return l && { ...l, travelers: l.travelers ? asBookingList(l.travelers) : l.travelers };
      },
    }),
    snapshot: { count: rows.length, versions: rows.reduce((sum, r) => sum + Number(r.version ?? 0), 0) },
  };
}

async function allPayments(c: Ctx): Promise<CanonicalPayment[]> {
  return (await paymentState(c)).payments;
}

async function paymentOf(c: Ctx, id: string, guard?: Guard): Promise<CanonicalPayment | undefined> {
  const state = await paymentState(c);
  if (guard) guard.paymentSnapshot = state.snapshot;
  return paymentsByReport(state.payments).get(id);
}

/**
 * An existing-payment report repeats its total, rather than silently moving new money to another payer.
 * One that names who paid must name that payment's payer (a payment has one payer: src/shared/payments.ts).
 */
async function validatePaymentLink(c: Ctx, d: BookingInput, correction: boolean, reporter: PersonId): Promise<Response | undefined> {
  if (!d.payment_id) return;
  const payments = await allPayments(c);
  const anchor = d.payment_id.startsWith("bk:") ? d.payment_id.slice(3) : undefined;
  const payment = anchor ? paymentsByReport(payments).get(anchor) : payments.find((p) => p.reports.some((r) => r.payment_id === d.payment_id));
  if (anchor && !payment) return err(c, 400, "That existing payment no longer exists: reload it");
  const canCorrect = correction && payment?.reports.some((r) => r.payment_id === d.payment_id);
  if (payment && !canCorrect && (payment.currency !== d.currency || payment.amount !== d.cost))
    return err(c, 409, "An existing payment report must repeat its amount and currency; choose a new payment for additional money");
  const payer = storedPayer(d.paid_by, reporter) ?? reporter;
  if (payment && !canCorrect && d.paid_by !== undefined && payer !== payment.payer)
    return err(c, 409, `That payment was paid by ${nameOf(payment.payer)}: change who paid on the payment itself, or choose a new payment`);
}

/** A paid booking that `user` may change; refunds do not depend on reservation status. */
async function refundableBooking(c: Ctx, id: string, user: PersonId): Promise<Row | Response> {
  const row = await tripData().prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Row>();
  if (!row) return err(c, 404, "Not found");
  if (!mayChangeBooking(row, user)) return err(c, 403, "Only the person who reported it, who paid for it, or someone it covers, can change it");
  if (row.cost_local == null || Number(row.cost_local) <= 0) return err(c, 400, "This booking has no paid cost to refund");
  return row;
}
const refundEvent = (db: D1Database, booking: Row, action: string, by: PersonId, detail: unknown, onlyIf: { sql: string; binds: unknown[] }) =>
  db.prepare(`INSERT INTO booking_events (id,booking_id,action,by_user_id,before,detail,at) SELECT ?,?,?,?,?,?,? WHERE ${onlyIf.sql}`)
    .bind(newId("be"), booking.id, action, by, JSON.stringify(booking), JSON.stringify(detail), now(), ...onlyIf.binds);

async function addRefund(c: Ctx, id: string, d: z.infer<typeof refundFields>, user: PersonId) {
  const booking = await refundableBooking(c, id, user);
  if (booking instanceof Response) return booking;
  const replay = () => (d.client_key ? tripData().prepare("SELECT * FROM booking_refunds WHERE booking_id=? AND client_key=?").bind(id, d.client_key).first<Row>() : Promise.resolve(null));
  const first = await replay();
  if (first) return c.json(refundOut(first));
  const { payments, snapshot } = await paymentState(c);
  const payment = paymentsByReport(payments).get(id);
  if (!payment) return err(c, 400, "This booking has no paid cost to refund");
  const local = refundLocal(payment, d.amount, d.currency);
  if (local === undefined || !Number.isFinite(local) || local <= 0) return err(c, 400, "This booking has no locked rate for that currency");
  const refundId = newId("rf");
  // Pending and received refunds reserve the same cap across all reports, atomically, in integer cents.
  const reportIds = payment.reports.map((r) => r.id);
  const fits = `(SELECT ROUND(COALESCE(SUM(amount_local),0)*100) FROM booking_refunds WHERE booking_id IN (${reportIds.map(() => "?").join(",")}))+? <= ?`;
  const cap = Math.round((payment.local as number) * 100);
  const [ins] = await tripData().batch([
    tripData().prepare(
      `INSERT INTO booking_refunds (id,booking_id,status,amount,currency,amount_local,fee,refunded_on,note,client_key,user_id,created_at)
       SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${snapshotSql} AND ${fits} ON CONFLICT DO NOTHING`,
    ).bind(refundId, id, d.status, d.amount, d.currency, local, d.fee ?? null, d.refunded_on ?? null, d.note ?? null, d.client_key ?? null, user, now(), ...snapshotBinds(snapshot), ...reportIds, Math.round(local * 100), cap),
    refundEvent(tripData(), booking, "refund_recorded", user, { refund: refundId, status: d.status, amount: d.amount, currency: d.currency, fee: d.fee ?? null }, { sql: "EXISTS (SELECT 1 FROM booking_refunds WHERE id=?)", binds: [refundId] }),
  ]);
  if (!ins.meta.changes) {
    const again = await replay(); // lost a race with the same retry
    if (again) return c.json(refundOut(again));
    const unchanged = await tripData().prepare(`SELECT 1 AS ok WHERE ${snapshotSql}`).bind(...snapshotBinds(snapshot)).first();
    if (!unchanged) return err(c, 409, "Booking payments changed meanwhile: reload before recording the refund");
    return err(c, 400, REFUND_OVER_LIMIT_ERROR);
  }
  const out = await tripData().prepare("SELECT * FROM booking_refunds WHERE id=?").bind(refundId).first<Row>();
  return c.json(refundOut(out!), 201);
}

async function changeRefund(c: Ctx, id: string, refundId: string, user: PersonId, patch: z.infer<typeof refundPatch> | null) {
  const booking = await refundableBooking(c, id, user);
  if (booking instanceof Response) return booking;
  const before = await tripData().prepare("SELECT * FROM booking_refunds WHERE id=? AND booking_id=?").bind(refundId, id).first<Row>();
  if (!before) return err(c, 404, "Not found");
  const db = tripData();
  // A racing PATCH or DELETE already removed it: nothing changes and no audit row is written.
  const [, change] = await db.batch([
    refundEvent(db, booking, patch ? "refund_changed" : "refund_removed", user, before, { sql: "EXISTS (SELECT 1 FROM booking_refunds WHERE id=?)", binds: [refundId] }),
    patch
      ? db.prepare("UPDATE booking_refunds SET status=?, refunded_on=COALESCE(?,refunded_on), updated_at=?, updated_by_id=? WHERE id=?").bind(patch.status, patch.refunded_on ?? null, now(), user, refundId)
      : db.prepare("DELETE FROM booking_refunds WHERE id=?").bind(refundId),
  ]);
  if (!change.meta.changes) return err(c, 404, "Not found");
  if (!patch) return c.json({ ok: true });
  const out = await db.prepare("SELECT * FROM booking_refunds WHERE id=?").bind(refundId).first<Row>();
  return out ? c.json(refundOut(out)) : err(c, 404, "Not found");
}

/** `expected_version`: the booking's `version` the app showed. Left out = no check. Empty cancel_policy clears it. */
const editBody = z.intersection(bookingBody, z.object({ expected_version: z.number().int().min(0).optional() }));

// ---------- paying what was still to pay (src/shared/to-pay.ts) ----------
const paidBody = z
  .object({
    /** What was actually paid (it may differ from what was expected: a card surcharge, the minibar). */
    amount: z.number().finite().positive().max(10_000_000),
    currency: enterableCurrencyField,
    /** Who paid; left out = the expected payer (the booking's paid_by), else whoever reports it. */
    paid_by: z.string().trim().min(1).max(100).optional(),
    /** The day it was paid: the rate locks to it. Left out = today in trip time. */
    paid_on: isoDate.optional(),
    expected_version: z.number().int().min(0).optional(),
    client_key: z.string().trim().min(8).max(100).regex(/^[\w.:-]+$/, "letters, digits, . : _ - only").optional(),
    ...chargedFields,
  })
  .strict()
  .superRefine((v, ctx) => checkCharged(v, ctx));

/**
 * "Paid": what was still to pay becomes a real payment, at the rate locked on the day it was paid.
 * A pay-later booking (nothing paid, full price known) becomes that payment in place, so the expected amount
 * is gone and only what was really paid counts. A deposit's balance is a new payment on the same ticket.
 * Any traveler may record it, at any time (before it falls due too): whoever stood at the desk paid it. Family members
 * never reach this route (userAuth).
 */
async function payBooking(c: Ctx, id: string, d: z.infer<typeof paidBody>, user: PersonId) {
  const row = await changeableBooking(c, id, user, { trusted: true });
  if (row instanceof Response) return row;
  const before = bookingIds(row);
  if (d.expected_version !== undefined && d.expected_version !== Number(row.version ?? 0)) {
    // A retried tap that already landed: the same payment is on the booking now.
    if (!before.is_deposit && before.cost === d.amount && before.currency === d.currency) return c.json(presentBooking(before));
    return err(c, 409, "This booking was changed meanwhile: reload it");
  }
  if (!before.is_deposit || before.total_cost == null) return err(c, 409, "This booking has nothing left to pay");
  const payer = d.paid_by ?? payerOf(before);
  const badPayer = paidByError(c.env, { paid_by: payer });
  if (badPayer) return err(c, 400, badPayer);
  const paidOn = d.paid_on ?? tripToday();
  if ((before.cost ?? 0) > 0) {
    // A deposit's balance: its own payment on the same ticket (the deposit keeps its own day and rate).
    const out = await insertBooking(c, {
      target_id: before.target_id,
      provider: before.provider ?? undefined,
      confirmation_ref: before.confirmation_ref ?? undefined,
      travelers: before.travelers ?? undefined,
      cost: d.amount,
      currency: d.currency,
      paid_on: paidOn,
      paid_by: payer,
      charged_amount: d.charged_amount,
      charged_currency: d.charged_currency,
      client_key: d.client_key,
      payment_id: d.client_key ? `new:${d.client_key}` : undefined,
    }, user);
    if (out instanceof Response) return out;
    if (out.fresh) await markDirty(tripData());
    return c.json(out.b, out.fresh ? 201 : 200);
  }
  // Pay later: nothing was paid, so no refund or shared payment can hang off it; still, never rewrite a shared one.
  const guard = versionOf(row);
  const payment = await paymentOf(c, id, guard);
  if (payment && payment.reports.length > 1) return err(c, 409, "Several reports share this booking: record the payment with Edit instead");
  const locked = lockFx(await fxFor(c.env, paidOn), d.amount, d.currency, d);
  const g = guardSql(guard);
  const at = now();
  const [, upd] = await tripData().batch([
    bookingEvent(tripData(), row, "edited", user, `paid ${d.amount} ${d.currency} (expected ${before.total_cost} ${before.currency})`, guard),
    tripData().prepare(
      `UPDATE booking_reports SET cost=?, currency=?, cost_local=?, fx=?, paid_on=?, paid_by_id=?, charged_amount=?, charged_currency=?, is_deposit=0, total_cost=NULL, due_on=NULL,
         synced_at=NULL, updated_at=?, updated_by_id=?, version=version+1 WHERE id=? AND ${g.sql}`,
    ).bind(d.amount, d.currency, locked.local, locked.fx ? JSON.stringify(locked.fx) : null, paidOn, storedPayer(payer, asPersonId(String(row.user_id))), d.charged_amount ?? null, d.charged_currency ?? null, at, user, id, ...g.binds),
  ]);
  if (!upd.meta.changes) return err(c, 409, "This booking was changed or cancelled meanwhile");
  await markDirty(tripData());
  const out = await tripData().prepare("SELECT * FROM booking_reports WHERE id=?").bind(id).first<Row>();
  return c.json(bookingOut(out!));
}

export function registerBookingRoutes(app: App) {
  registerOwnerRoutes(app); // PUT /bookings/owner (declared before /bookings/:id routes)
  registerBookingPartyRoutes(app); // PUT /bookings/party (likewise)
  app.post("/bookings", async (c) => {
    const [d, bad] = await parse(c, bookingBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.target_id, "items");
    if (unknown) return unknown;
    const out = await insertBooking(c, d, c.get("userId"));
    if (out instanceof Response) return out;
    if (out.fresh) await markDirty(tripData());
    return c.json(out.b, out.fresh ? 201 : 200);
  });

  app.patch("/bookings/:id", async (c) => {
    const [d, bad] = await parse(c, editBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.target_id, "items");
    if (unknown) return unknown;
    const { expected_version, ...input } = d;
    return editBooking(c, c.req.param("id"), input, c.get("userId"), expected_version);
  });

  app.post("/bookings/:id/paid", async (c) => {
    const [d, bad] = await parse(c, paidBody);
    if (bad) return bad;
    return payBooking(c, c.req.param("id"), d, c.get("userId"));
  });

  app.post("/bookings/:id/cancel", async (c) => {
    const [d, bad] = await parse(c, statusNote);
    if (bad) return bad;
    return cancelBooking(c, c.req.param("id"), d.note, c.get("userId"));
  });

  app.post("/bookings/:id/supersede", async (c) => {
    const [d, bad] = await parse(c, supersedeBody);
    if (bad) return bad;
    return supersedeBooking(c, c.req.param("id"), d, c.get("userId"));
  });

  app.post("/bookings/:id/refunds", async (c) => {
    const [d, bad] = await parse(c, refundFields);
    if (bad) return bad;
    return addRefund(c, c.req.param("id"), d, c.get("userId"));
  });

  app.patch("/bookings/:id/refunds/:refund", async (c) => {
    const [d, bad] = await parse(c, refundPatch);
    if (bad) return bad;
    return changeRefund(c, c.req.param("id"), c.req.param("refund"), c.get("userId"), d);
  });

  app.delete("/bookings/:id/refunds/:refund", (c) => changeRefund(c, c.req.param("id"), c.req.param("refund"), c.get("userId"), null));
}
