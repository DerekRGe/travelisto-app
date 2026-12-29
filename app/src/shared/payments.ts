/**
 * The one list of money actually paid for bookings. Budget (paid) and Spend (settle up) both read it,
 * so they can't disagree, and a payment counts once however many reports describe it.
 *
 *   const payments = canonicalPayments([...activeBookings, ...closedBookings], refunds, { everyone, leg })
 *   payments[0].net_local // what it cost after refunds that have actually come back
 *
 * Explicit payment_id links reports of one transaction. `bk:<report id>` links to an existing legacy
 * payment without rewriting its reports. New payments can always have distinct explicit ids.
 * Legacy inference keeps same-item amounts separate by payer and paid_on; unknown dates stay unknown.
 * Matching money and coverage on different items can describe one shared ticket despite different FX
 * lock dates. A strict subset report on the same item/day/payer can describe seats in a wider payment;
 * equal coverage at a different price is never a duplicate. Explicit links resolve ambiguous histories.
 * Replacements carry only the same ticket, payer and native money, unless explicitly linked as a
 * correction. The earliest report supplies payer and FX; an explicit replacement correction supplies price.
 * The payer is `paid_by ?? user` (payerOf): who reported a booking (`user`) is only who booked it, for
 * display and permissions. Every grouping rule above keys on the payer, so two reports of one ticket that
 * name different payers are different money (as two reporters always were). An explicit payment_id or a
 * legacy multileg twin can still hold reports that disagree: the earliest report's payer wins. The worker
 * keeps that rare: it refuses a link naming another payer, and changing who paid on one report changes
 * every report of its payment (worker/bookings.ts).
 * Refunds reduce the transaction's net cost, shared equally by its original covered travelers. They do
 * not remove a traveler from the financial split: reservation cancellation and cost allocation differ.
 * Reservation status is not financial history: a cancelled booking keeps its payment. A pending refund
 * doesn't reduce paid; a received one does.
 */
import type { BookingRefund, BookingReport, FxLock } from "./api";

export interface PaymentOpts {
  /** Everyone on the trip. Empty before the plan loads: every report then covers "*". */
  everyone: readonly string[];
  /** A transport leg's travelers and date; undefined for anything else. */
  leg?: (targetId: string) => { travelers?: string | null; date?: string | null; depart_time?: string | null } | undefined;
}

export interface CanonicalPayment {
  /** Stable: `pay:<payment_id>`, or `bk:<the earliest report's id>`. */
  id: string;
  /** Every report of this payment, earliest first. */
  reports: BookingReport[];
  /** Who paid: the earliest report's payer (`paid_by ?? user`). */
  payer: string;
  /** The report that supplies this payment's amount and original FX lock. */
  source_report_id: string;
  /** The item it counts on: the first leg it was reported on. */
  target_id: string;
  /** Who it covers (for an unnamed hotel-style report: everyone the item is for). */
  covered: string[];
  unspecified: boolean;
  amount: number | null;
  currency: string | null;
  /** Locked amount in the trip currency (LOCAL_CURRENCY). Null only for rows from before rates were locked. */
  local: number | null;
  fx: FxLock | null;
  date: string;
  /** "closed" once every report is cancelled or replaced. */
  status: "active" | "closed";
  received_local: number;
  pending_local: number;
  /** Paid less refunds received, never below zero. Null when `local` is. */
  net_local: number | null;
}

/** Whose money it was: `paid_by` when someone else's card paid, else whoever reported it. */
export const payerOf = (r: Pick<BookingReport, "user" | "paid_by">): string => r.paid_by?.trim() || r.user;

/**
 * The payer's account id, to compare with isMe(id, name): `paid_by_id` when an explicit payer applies, else the reporter's `user_id`.
 * Undefined for a legacy row with no id (an explicit `paid_by` without `paid_by_id` is never given the reporter's id: that is someone else).
 */
export const payerIdOf = (r: Pick<BookingReport, "paid_by" | "paid_by_id" | "user_id">): string | undefined => (r.paid_by?.trim() ? r.paid_by_id : r.user_id) || undefined;

const names = (s: string) => s.split(/\s*,\s*/).map((n) => n.trim()).filter(Boolean);
const nameKey = (n: string) => n.trim().toLowerCase();
const round2 = (n: number) => Math.round(n * 100) / 100;

/** One ticket: same provider and confirmation number (case-insensitive). Reports without a number are their own ticket. */
export const ticketKey = (r: BookingReport) => {
  const ref = r.confirmation_ref?.trim().toUpperCase();
  return ref ? `${(r.provider ?? "").trim().toLowerCase()}|${ref}` : `id:${r.id}`;
};

const forWhomOf = (id: string, o: PaymentOpts) => {
  const s = o.leg?.(id)?.travelers?.trim();
  return !s || nameKey(s) === "all" ? [...o.everyone] : names(s);
};

/**
 * Who a report covers on its own item, as lower-cased keys. On a leg, naming nobody means the whole leg.
 * On anything else it's "unspecified" (it may be one of two rooms). Names outside the item don't count.
 */
export function reportCover(r: BookingReport, o: PaymentOpts): { who: string[]; unspecified: boolean } {
  if (!o.everyone.length) return { who: ["*"], unspecified: false };
  if (!r.travelers?.trim() && !o.leg?.(r.target_id)) return { who: [], unspecified: true };
  const forWhom = forWhomOf(r.target_id, o);
  const want = new Set(forWhom.map(nameKey));
  const s = r.travelers?.trim();
  const listed = !s || nameKey(s) === "all" ? forWhom : names(s);
  return { who: [...new Set(listed.map(nameKey))].filter((k) => want.has(k)), unspecified: false };
}

const orderOf = (id: string, o: PaymentOpts) => {
  const leg = o.leg?.(id);
  return `${leg?.date ?? "9999-12-31"}T${leg?.depart_time ?? "99:99"}|${id}`;
};

const hasCost = (r: BookingReport) => (r.cost_local != null && Number.isFinite(r.cost_local)) || (r.cost ?? 0) > 0;
const isReal = (r: BookingReport) => !!(r.provider?.trim() || r.confirmation_ref?.trim());
/** Native amount and currency. Rows with only a locked trip-currency amount (never written by the worker) fall back to that. */
const moneyKey = (r: BookingReport) => (r.cost != null ? `${Math.round(r.cost * 100)}|${r.currency ?? ""}` : `local:${Math.round((r.cost_local as number) * 100)}`);
const sameMoney = (a: BookingReport, z: BookingReport) => (z.cost ?? 0) > 0 && ticketKey(a) === ticketKey(z) && nameKey(payerOf(a)) === nameKey(payerOf(z)) && moneyKey(a) === moneyKey(z);
const isClosed = (r: BookingReport) => (r.status ?? "active") !== "active";

export function canonicalPayments(reports: readonly BookingReport[], refunds: readonly BookingRefund[] | undefined, o: PaymentOpts): CanonicalPayment[] {
  const usable = reports.filter((r) => isReal(r) && hasCost(r)).sort((a, z) => a.created_at.localeCompare(z.created_at));
  const replacement = new Map(usable.filter((r) => r.supersedes).map((r) => [r.supersedes as string, r]));
  const carried = new Map<string, BookingReport>();
  for (const r of usable) {
    const next = replacement.get(r.id);
    if (next && !(r.payment_id?.trim() && next.payment_id?.trim()) && sameMoney(r, next)) carried.set(r.id, next);
  }

  // A replacement that didn't carry is its own payment, even when it would otherwise look like a re-report.
  const present = new Set(usable.map((r) => r.id));
  const severed = (r: BookingReport) => (replacement.has(r.id) && !carried.has(r.id)) || (!!r.supersedes && present.has(r.supersedes) && !carried.has(r.supersedes));

  // A legacy replacement client may omit payment_id. A carried chain still retains its explicit
  // identity so a later ordinary report can link to it without creating a second payment group.
  const inheritedIds = new Map<string, string>();
  for (const old of usable) {
    if (!old.payment_id?.trim() || !carried.has(old.id)) continue;
    let tip = carried.get(old.id);
    for (let hops = 0; tip && carried.has(tip.id) && hops < usable.length; hops++) tip = carried.get(tip.id);
    if (tip) inheritedIds.set(tip.id, old.payment_id.trim());
  }

  type Group = { reports: BookingReport[]; who: Set<string>; unspecified: boolean; explicit: boolean; ticket: string };
  const groups = new Map<string, Group>();
  for (const r of usable) {
    if (carried.has(r.id)) continue;
    const { who, unspecified } = reportCover(r, o);
    if (!who.length && !unspecified) continue; // a report for nobody on the item counts for nothing
    const ticket = ticketKey(r);
    const money = `${moneyKey(r)}|${r.is_deposit ? "deposit" : "payment"}|${r.paid_on ?? ""}|${nameKey(payerOf(r))}`;
    const identity = r.payment_id?.trim() ?? inheritedIds.get(r.id);
    const paymentId = identity === `bk:${r.id}` ? undefined : identity;
    const key = paymentId
      ? `p:${paymentId}`
      : unspecified
        ? `u|${ticket}|${r.target_id}|${money}`
        : `t|${ticket}|${[...who].sort().join(",")}|${money}${severed(r) ? `|x:${r.id}` : ""}`;
    const g = groups.get(key) ?? { reports: [], who: new Set<string>(), unspecified, explicit: !!paymentId, ticket };
    g.reports.push(r);
    for (const k of who) g.who.add(k);
    groups.set(key, g);
  }
  // A carried report joins the end of its chain (A→C→D), so refunds on any of them apply.
  const groupOf = new Map([...groups.values()].flatMap((g) => g.reports.map((r) => [r.id, g] as const)));
  for (const old of usable) {
    let next = carried.get(old.id);
    for (let hops = 0; next && carried.has(next.id) && hops < usable.length; hops++) next = carried.get(next.id);
    const g = next && groupOf.get(next.id);
    if (g) {
      g.reports.push(old);
      g.reports.sort((a, z) => a.created_at.localeCompare(z.created_at));
    }
  }

  const list = [...groups.values()];
  const dropped = new Set<Group>();
  const breakdowns = new Set<BookingReport>();
  // Where it counts: the first active leg (a replacement may have moved it), else the first leg.
  const homeOf = (g: Group) => (g.reports.some((r) => !isClosed(r)) ? g.reports.filter((r) => !isClosed(r)) : g.reports).map((r) => r.target_id).sort((a, z) => orderOf(a, o).localeCompare(orderOf(z, o)))[0];
  const merge = (into: Group, from: Group) => {
    into.reports.push(...from.reports);
    into.reports.sort((a, z) => a.created_at.localeCompare(z.created_at));
    for (const k of from.who) into.who.add(k);
    into.unspecified ||= from.unspecified;
    dropped.add(from);
  };
  const inferred = (g: Group) => !g.explicit && !g.ticket.startsWith("id:") && !g.reports.some((r) => r.is_deposit || severed(r));
  // Legacy multileg tickets were routinely reported once per leg, sometimes with a different paid_on
  // (and hence FX lock). Preserve those links; distinct same-item transactions must never use this path.
  for (const g of list) {
    if (dropped.has(g) || !inferred(g) || g.unspecified) continue;
    const twin = list.find((w) => w !== g && !dropped.has(w) && inferred(w) && !w.unspecified &&
      w.ticket === g.ticket && moneyKey(w.reports[0]) === moneyKey(g.reports[0]) &&
      w.who.size === g.who.size && [...g.who].every((k) => w.who.has(k)) &&
      !g.reports.some((r) => w.reports.some((x) => x.target_id === r.target_id)));
    if (twin) merge(g, twin);
  }
  // A legacy seat breakdown can join a wider report only for a strict subset on the same payment day
  // and payer. Equal coverage with a different amount describes separate money, never a breakdown.
  for (const g of [...list].sort((a, z) => a.who.size - z.who.size)) {
    if (dropped.has(g) || !inferred(g) || g.unspecified) continue;
    const wider = list.find((w) => w !== g && !dropped.has(w) && inferred(w) && !w.unspecified &&
      w.ticket === g.ticket && w.who.size > g.who.size && [...g.who].every((k) => w.who.has(k)) &&
      w.reports.some((a) => g.reports.some((z) => a.target_id === z.target_id &&
        nameKey(payerOf(a)) === nameKey(payerOf(z)) && (a.paid_on ?? "") === (z.paid_on ?? "") &&
        a.currency === z.currency && (a.cost ?? a.cost_local ?? 0) >= (z.cost ?? z.cost_local ?? 0))));
    if (wider && homeOf(g) === homeOf(wider)) {
      for (const r of g.reports) breakdowns.add(r);
      merge(wider, g);
    }
  }
  // The ordinary report form links to a legacy payment by its stable canonical id. Pull the whole
  // inferred group (including old refunds and multileg reports), rather than just the anchor row.
  for (const g of list) {
    if (dropped.has(g) || !g.explicit) continue;
    for (const r of [...g.reports]) {
      const anchor = r.payment_id?.startsWith("bk:") ? r.payment_id.slice(3) : undefined;
      if (!anchor) continue;
      const legacy = list.find((w) => w !== g && !dropped.has(w) && w.reports.some((x) => x.id === anchor));
      if (legacy) merge(g, legacy);
    }
  }

  const refundsOf = new Map<string, BookingRefund[]>();
  for (const f of refunds ?? []) refundsOf.set(f.booking_id, [...(refundsOf.get(f.booking_id) ?? []), f]);

  return list.filter((g) => !dropped.has(g)).map((g) => {
    const first = g.reports[0];
    // Only an explicitly linked replacement corrects price. Merely linking to a carried legacy chain
    // must retain its original lock; a later duplicate report must not replace a correction's lock either.
    const corrected = [...g.reports].reverse().find((r) => r.supersedes && r.payment_id?.trim() &&
      g.reports.some((old) => old.id === r.supersedes && old.payment_id?.trim() === r.payment_id?.trim() && moneyKey(old) !== moneyKey(r)));
    const priced = corrected ?? g.reports.find((r) => !breakdowns.has(r) && r.cost_local != null) ?? first;
    const money = g.reports.flatMap((r) => refundsOf.get(r.id) ?? []);
    const received = round2(money.filter((f) => f.status === "received").reduce((a, f) => a + f.amount_local, 0));
    const pending = round2(money.filter((f) => f.status === "pending").reduce((a, f) => a + f.amount_local, 0));
    const local = priced.cost_local ?? null;
    const everyone = forWhomOf(first.target_id, o);
    const paymentId = g.reports.find((r) => r.payment_id?.trim())?.payment_id?.trim();
    return {
      id: paymentId ? `pay:${paymentId}` : `bk:${first.id}`,
      reports: g.reports,
      payer: payerOf(first),
      source_report_id: priced.id,
      target_id: homeOf(g),
      covered: g.unspecified ? everyone : o.everyone.filter((n) => g.who.has(nameKey(n))).concat(g.who.has("*") ? ["*"] : []),
      unspecified: g.unspecified,
      amount: priced.cost ?? null,
      currency: priced.currency ?? null,
      local,
      fx: priced.fx ?? null,
      date: first.paid_on ?? first.created_at.slice(0, 10),
      status: g.reports.every(isClosed) ? "closed" : "active",
      received_local: received,
      pending_local: pending,
      net_local: local == null ? null : Math.max(0, round2(local - received)),
    };
  });
}

/** Inferred membership depends on the original reports' ticket, coverage and deposit keys. */
export function isInferredSharedPayment(payment: CanonicalPayment): boolean {
  return payment.reports.length > 1 && payment.reports.some((r) => !r.payment_id?.trim());
}

/** Keep-current edits must neither ignore a duplicate's correction nor split an inferred payment. */
export function mayCorrectPaymentMoney(payment: CanonicalPayment, reportId: string): boolean {
  return payment.source_report_id === reportId && (payment.reports.length === 1 || payment.reports.every((r) => Boolean(r.payment_id?.trim())));
}

/** Each payment by every report that belongs to it. */
export function paymentsByReport(payments: readonly CanonicalPayment[]): Map<string, CanonicalPayment> {
  const out = new Map<string, CanonicalPayment>();
  for (const p of payments) for (const r of p.reports) out.set(r.id, p);
  return out;
}
