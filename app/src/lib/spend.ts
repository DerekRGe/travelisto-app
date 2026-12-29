/**
 * Spend and settle up: who paid what during the trip and who owes whom.
 *
 *   const bal = balances(rows, travelers, cur, latest)    // Map name -> amount in cur (+ = is owed, − = owes)
 *   settleUp(bal, squareIn(cur, latest))                  // [{ from: "Blair", to: "Alex", amount: 33.04 }]
 *   fmtMoney(33.04, cur, "cents")                         // "XA$33.04"
 *
 * Every spend is shared equally by the people in `split`. A settle-up payment
 * (kind "payment") is paid by one person to the one person in `split`, so it
 * goes through the same maths. Each spend converts to the local currency (local currency) at the rate locked on the day
 * it was paid (`amount_local` and `fx`, set by the server).
 *
 * Every value has a date. The page shows one currency at a time, and each entry (spend, booking payment,
 * settle-up payment) is converted at the rate of its own date: the same lock that gave its local value
 * (`rowValue`). So a spend paid in the display currency shows exactly what was paid. Every total, share,
 * balance and transfer is a sum of those per-entry values (a share is the entry's value over its split),
 * so the page adds up in whichever currency it shows and balances sum to zero. Round only to print.
 *
 * Which rate a date gets is decided by the server when it locks the entry (worker/fx.ts fxFor): the ECB
 * rate for that day; a weekend, a holiday or today before the ECB publishes takes the nearest earlier ECB
 * day; a future date takes today's; with no ECB rate reachable, the nearest earlier stored day, else the
 * newest. An entry with no lock yet (saved offline, not synced) uses the newest rates the app has, shown ≈.
 *
 * A currency added to the trip later (roadmap D.3) is not in the locks made before it (Q.3, N4). Such an entry has no value in it
 * (`rowValue` null, never NaN); balances, totals and Settle up are then worked out in the trip's own currency, which every lock
 * carries, and the page says so (`settleFigures`). Debts stay what was locked; no lock is rewritten.
 *
 * Bookings count too: one of us paying for something others share (Alex paying the hotel room for all
 * three) becomes a read-only spend, so Settle up has one total. It's derived from the same list as
 * Budget's paid total (src/shared/payments.ts), never copied. A cancelled booking still counts for what
 * it cost, less any refund that has come back.
 *
 *   const rows = [...expenses, ...owing(bookingPayments(reports, itemIndex, travelers, refunds))]
 */
import { BedDouble, CarTaxiFront, Plane, Receipt, TrainFront, ShoppingBag, Ticket, UtensilsCrossed, type LucideIcon } from "lucide-react";
import type { Tone } from "@/components/IconTile";
import type { BookingRefund, BookingReport, Expense, ExpenseCategory, ExpenseCurrency, Traveler } from "@/shared/api";
import type { TransportLeg } from "@/shared/schema";
import { legRoute, type IndexedItem, type ItemKind } from "@/lib/items";
import { locale, t } from "@/i18n";
import { roster as rosterNow } from "@/lib/roster";
import { resolveToken } from "@/lib/spend-people";
import { localPer, convert, toLocal as convertToLocal, type RateSet } from "@/shared/fx";
import { canonicalPayments, type CanonicalPayment } from "@/shared/payments";
import type { DisplayCurrency } from "@/lib/currency";
import { shareFraction, whoShares } from "@/shared/shares";
import { addDays, dateRange } from "@/lib/dates";
import { currencySymbol, enterableCurrencies, tripSettings } from "@/shared/trip-settings";

/** Rates by code, local currency per 1 unit (src/shared/fx.ts). */
export type Rates = RateSet;

/** `label` is a getter, so it reads in the current language. */
const category = (id: ExpenseCategory, icon: LucideIcon, tone: Tone) => ({
  icon,
  tone,
  get label() {
    return t.money.spend.categories[id];
  },
});
export const CATEGORY_META: Record<ExpenseCategory, { label: string; icon: LucideIcon; tone: Tone }> = {
  food: category("food", UtensilsCrossed, "clay"),
  // Getting around a city (taxi, Uber, bus). Getting between cities is flights and trains.
  transport: category("transport", CarTaxiFront, "teal"),
  flights: category("flights", Plane, "blue"),
  trains: category("trains", TrainFront, "blue"),
  lodging: category("lodging", BedDouble, "gold"),
  tickets: category("tickets", Ticket, "plum"),
  shopping: category("shopping", ShoppingBag, "red"),
  other: category("other", Receipt, "sand"),
};

export const toLocal = (amount: number, cur: ExpenseCurrency, r: Rates) => convertToLocal(amount, cur, r);

/**
 * The spend in local currency: its locked amount, or an estimate at the planning rates while it isn't locked yet. Undefined when it
 * is not locked and the planning rates have no rate for its currency (Q.3: unavailable, never NaN).
 */
export const expenseLocal = (e: Expense, r: Rates): number | undefined => e.amount_local ?? toLocal(e.amount, e.currency, r);

/** True when the local currency value is still an estimate (saved offline, or from before rates were locked). */
export const isEstimate = (e: Expense) => e.currency !== tripSettings().money.localCurrency && e.amount_local == null;

/**
 * Everyone's balance in `cur` (+ = is owed, − = owes): each entry at its own date's rate (`rowValue`), the
 * payer credited its value and each person in the split debited an equal share. Sums to zero.
 * `latest`: the newest rates, only for an entry with no lock yet.
 * null when any entry has no value in `cur` (Q.3): a balance that leaves an entry out is not a balance. `settleFigures` picks a
 * currency every entry has.
 */
export function balances(expenses: readonly Expense[], travelers: readonly Traveler[], cur: DisplayCurrency, latest: Rates): Map<Traveler, number> | null {
  const bal = new Map<Traveler, number>(travelers.map((t) => [t, 0]));
  const add = (who: Traveler, v: number) => bal.set(who, (bal.get(who) ?? 0) + v);
  for (const e of expenses) {
    if (!e.split.length) continue;
    const v = rowValue(e, cur, latest).value;
    if (v === null) return null;
    add(e.paid_by, v);
    for (const who of whoShares(e)) add(who, -v * shareFraction(e, who));
  }
  return bal;
}

/** True for a cost only the payer shares (their own flight, ticket, room or coffee): nobody owes anything on it. */
export const payerOnly = (e: Pick<Expense, "paid_by" | "split">) => e.split.length === 1 && e.split[0] === e.paid_by;

/**
 * The entries that can make someone owe someone: everything but payer-only costs. A payer-only cost nets to
 * zero in `balances` anyway (paid v, owes v); leaving it out keeps Settle up identical to the cent.
 */
export const owing = <T extends Pick<Expense, "paid_by" | "split">>(rows: readonly T[]): T[] => rows.filter((e) => !payerOnly(e));

/**
 * What two people paid for each other, on their own: the part of `me`'s costs each other person paid, the part
 * of theirs `me` paid, and the net (`owe` > 0: me owes them), settle-up payments between the two included.
 * Settle up nets everyone into the fewest transfers, so a debt between two people can be missing from it;
 * this is the number that explains where it went. Each person's `owe` over everyone sums to minus their balance.
 *
 *   pairDebts(rows, "Alex", travelers, cur, latest).get("Casey") // { theyPaid: 1007.58, iPaid: 841.07, paidBack: false, owe: 166.51 }
 */
export function pairDebts(expenses: readonly Expense[], me: Traveler, travelers: readonly Traveler[], cur: DisplayCurrency, latest: Rates): Map<Traveler, { theyPaid: number; iPaid: number; paidBack: boolean; owe: number }> | null {
  const out = new Map(travelers.filter((n) => n !== me).map((n) => [n, { theyPaid: 0, iPaid: 0, paidBack: false, owe: 0 }]));
  for (const e of expenses) {
    if (!e.split.length) continue;
    const whole = rowValue(e, cur, latest).value;
    if (whole === null) return null;
    const mine = e.paid_by === me;
    for (const who of whoShares(e)) {
      const part = whole * shareFraction(e, who);
      // Someone else paid part of my costs, or I paid part of theirs.
      const pair = mine ? out.get(who) : who === me ? out.get(e.paid_by) : undefined;
      if (!pair) continue;
      pair.owe += mine ? -part : part;
      if (e.kind === "payment") pair.paidBack = true;
      else if (mine) pair.iPaid += part;
      else pair.theyPaid += part;
    }
  }
  return out;
}

/** What each person paid for the group and their share of it (spends only, not settle-up payments), in `cur`, entry by entry. null when an entry has no value in `cur`. */
export function paidAndShare(expenses: readonly Expense[], travelers: readonly Traveler[], cur: DisplayCurrency, latest: Rates): Map<Traveler, { paid: number; share: number }> | null {
  const out = new Map<Traveler, { paid: number; share: number }>(travelers.map((n) => [n, { paid: 0, share: 0 }]));
  for (const e of expenses) {
    if (e.kind !== "expense" || !e.split.length) continue;
    const v = rowValue(e, cur, latest).value;
    if (v === null) return null;
    const payer = out.get(e.paid_by);
    if (payer) payer.paid += v;
    for (const who of whoShares(e)) {
      const p = out.get(who);
      if (p) p.share += v * shareFraction(e, who);
    }
  }
  return out;
}

/** The sum of entries in `cur`, each at its own date's rate; null when an entry has no value in `cur`. */
export function totalIn(expenses: readonly Expense[], cur: DisplayCurrency, latest: Rates): number | null {
  let sum = 0;
  for (const e of expenses) {
    const v = rowValue(e, cur, latest).value;
    if (v === null) return null;
    sum += v;
  }
  return sum;
}

/** A spend on the Spend page: one typed in, or one derived from a booking (`booking_id` set, edited on Bookings). */
export type SpendRow = Expense & { booking_id?: string; /** the booked item, for the link to its booking */ target_id?: string; /** the payment behind it (src/shared/payments.ts) */ payment?: CanonicalPayment };

const BOOKING_CATEGORY: Partial<Record<ItemKind, ExpenseCategory>> = {
  hotel: "lodging",
  transport: "transport",
  restaurant: "food",
  experience: "tickets",
};

/** The spend category for a plan item: a hotel is lodging, a flight leg flights, a rail leg trains, any other leg local transport. */
export function categoryFor(entry: Pick<IndexedItem, "kind" | "item"> | undefined): ExpenseCategory {
  if (entry?.kind === "transport") {
    const leg = (entry.item as TransportLeg).kind;
    if (leg === "flight") return "flights";
    if (leg === "hsr" || leg === "train") return "trains";
  }
  return (entry && BOOKING_CATEGORY[entry.kind]) ?? "other";
}

/**
 * The few colours of Spend's day chart. Eight categories stacked in a column made slivers nobody could
 * read, so the chart has four bands: getting between cities (flights, trains: two blues), the hotel, and
 * everything bought day to day in one colour. The category rows under the chart carry the detail.
 */
export type SpendBand = "flights" | "trains" | "lodging" | "daily";
export const SPEND_BANDS: SpendBand[] = ["lodging", "daily", "trains", "flights"];
export const bandOf = (c: ExpenseCategory): SpendBand => (c === "flights" || c === "trains" || c === "lodging" ? c : "daily");
export const BAND_COLOR: Record<SpendBand, string> = {
  flights: "var(--tone-blue)",
  trains: "color-mix(in oklab, var(--tone-blue) 50%, var(--color-card, var(--card)))",
  lodging: "var(--tone-gold)",
  daily: "var(--tone-clay)",
};

/** A plan item's name as a spend's description: a leg's route, anything else its English name. */
export const itemTitle = (entry: IndexedItem) => (entry.kind === "transport" ? legRoute(entry.item as TransportLeg) : entry.name_en);

/**
 * A booking as the Worker works with it: the reporter, the payer and who it covers as account ids. A report without ids keeps its names, resolved through the
 * roster by the one rule of lib/spend-people.ts (a name only one person has is that person; an ambiguous or unknown name stays a name, never merged).
 */
export const idForm = (r: BookingReport, people: readonly Person[] = rosterNow()): BookingReport => {
  const tok = (name: string) => resolveToken(name, people);
  return {
    ...r,
    user: r.user_id ?? tok(r.user),
    paid_by: r.paid_by ? (r.paid_by_id ?? tok(r.paid_by)) : r.paid_by,
    travelers: r.traveler_ids?.length ? r.traveler_ids.join(", ") : r.travelers ? r.travelers.split(/\s*,\s*/).filter(Boolean).map(tok).join(", ") : r.travelers,
  };
};
/** A transport leg as the payments see it in the id form: its travelers are its account ids (`traveler_ids` when the plan view has them, else its names resolved through the roster). */
export const idLeg = <L extends { travelers?: string | null; traveler_ids?: string[] }>(leg: L | undefined, people: readonly Person[] = rosterNow()): L | undefined => {
  if (!leg) return leg;
  if (leg.traveler_ids?.length) return { ...leg, travelers: leg.traveler_ids.join(", ") };
  return leg.travelers ? { ...leg, travelers: leg.travelers.split(/\s*,\s*/).filter(Boolean).map((n) => resolveToken(n, people)).join(", ") } : leg;
};
/** The options for the payments in the id form: everyone as tokens, and a leg's people as the same tokens. */
const idPaymentOpts = (items: Map<string, IndexedItem>, people: readonly Person[]) => ({
  everyone: people.map((p) => p.id ?? p.name),
  leg: (id: string) => {
    const entry = items.get(id);
    return entry?.kind === "transport" ? idLeg(entry.item as TransportLeg, people) : undefined;
  },
});

/**
 * The booking payments grouped by account id (roadmap 3.16): who paid, who reported and who a booking covers are ids, so two people with one display name never share
 * a payment. A report from before ids (or a person with no id yet) is by name. Budget, Bookings and the booking form read their payments through this, not through
 * `canonicalPayments` with names. `leg`: a transport leg of the plan (its `traveler_ids` when it has them).
 */
export function paymentsByPerson(
  reports: readonly BookingReport[],
  refunds: readonly BookingRefund[] | undefined,
  leg: (targetId: string) => (Partial<Pick<TransportLeg, "date" | "depart_time">> & { travelers?: string | null; traveler_ids?: string[] }) | undefined,
  people: readonly (Traveler | Person)[] = rosterNow(),
): CanonicalPayment[] {
  const everyone = people.map((p) => (typeof p === "string" ? p : (p.id ?? p.name)));
  const known = asPeople(people);
  return canonicalPayments(reports.map((r) => idForm(r, known)), refunds, { everyone, leg: (id) => idLeg(leg(id), known) });
}

/** A person as the roster has them: an account id (null before ids) and the name shown. */
export interface Person {
  id: string | null;
  name: string;
}
const asPeople = (list: readonly (Traveler | Person)[]): Person[] => list.map((p) => (typeof p === "string" ? { id: null, name: p } : p));

/** Every paid transaction, including active and fully refunded payments, so refunds remain editable. */
export const refundablePayments = (reports: readonly BookingReport[], items: Map<string, IndexedItem>, travelers: readonly (Traveler | Person)[], refunds?: readonly BookingRefund[]) =>
  canonicalPayments(reports.map((r) => idForm(r, asPeople(travelers))), refunds, idPaymentOpts(items, asPeople(travelers))).filter((p) => (p.amount ?? 0) > 0);

/**
 * Every booking payment as a spend row, after refunds received (refunded in full: left out). This is what
 * Budget counts as paid, row for row. A payment covering only the payer is here too, though nobody owes on it.
 */
export function bookingPayments(reports: readonly BookingReport[], items: Map<string, IndexedItem>, travelers: readonly (Traveler | Person)[], refunds?: readonly BookingRefund[]): SpendRow[] {
  // The payments are worked out by account id (the reporter, the payer and who a booking covers, and a leg's travelers), the way the Worker does it: two people with
  // one display name stay two. A person with no id (a name only, from a cache written before ids) is its name. Names come back out only on the rows, to show.
  const people = travelers.map((p) => (typeof p === "string" ? { id: null, name: p } : p));
  const canon = new Map(people.map((p) => [p.id ?? p.name, p]));
  const payments = canonicalPayments(reports.map((r) => idForm(r, people)), refunds, idPaymentOpts(items, people));
  const out: SpendRow[] = [];
  for (const p of payments) {
    const currency = p.currency?.toUpperCase() as ExpenseCurrency;
    if (!p.amount || p.amount <= 0 || !enterableCurrencies().includes(currency)) continue;
    const payerPerson = canon.get(p.payer);
    if (!payerPerson) continue;
    const payer = payerPerson.name;
    const covers = [...new Set(p.covered)].flatMap((token) => canon.get(token) ?? []);
    const split = covers.map((c) => c.name);
    if (!split.length || p.net_local === 0) continue;
    const refunded = p.received_local > 0;
    const entry = items.get(p.target_id);
    const first = p.reports[0];
    out.push({
      id: p.id,
      booking_id: first.id,
      target_id: p.target_id,
      kind: "expense",
      paid_by: payer,
      ...(payerPerson.id ? { paid_by_id: payerPerson.id } : {}),
      // Less a refund, shown in the currency it was paid in.
      amount: p.local && p.net_local != null ? Math.round((p.amount * p.net_local) / p.local * 100) / 100 : p.amount,
      currency,
      amount_local: p.net_local,
      fx: p.fx,
      charged_amount: refunded ? null : (first.charged_amount ?? null),
      charged_currency: refunded ? null : (first.charged_currency ?? null),
      description: !entry ? (first.provider ?? p.target_id) : itemTitle(entry),
      category: categoryFor(entry),
      date: p.date,
      split,
      ...(covers.every((c) => c.id) ? { split_ids: covers.map((c) => c.id as string) } : {}),
      created_by: payer,
      ...(payerPerson.id ? { created_by_id: payerPerson.id } : {}),
      created_at: first.created_at,
      payment: p,
    });
  }
  return out;
}

/** The days a plan item happens on: a hotel's nights (check-in up to the night before check-out), anything else its date. */
function itemDays(entry: IndexedItem | undefined): string[] {
  const it = entry?.item as { date?: string | null; check_in?: string | null; check_out?: string | null } | undefined;
  if (!it) return [];
  if (it.check_in && it.check_out && it.check_in < it.check_out) return dateRange(it.check_in, addDays(it.check_out, -1)).slice(0, 60);
  return it.date ? [it.date] : [];
}

/**
 * The days a cost is for, which is not always the day it was paid: a hotel paid in October belongs to its
 * nights, a train ticket to the day of travel, a return flight to both travel days. Spend's day chart
 * spreads the cost evenly over these. A booking takes the days of every item its payment covers; a typed-in
 * spend linked to a plan item takes that item's; anything else (and a settle-up payment) keeps its own date.
 *
 *   costDays(hotelBooking, items) // ["2027-02-09", "2027-02-10", "2027-02-11"]
 */
export function costDays(e: SpendRow, items: Map<string, IndexedItem>): string[] {
  if (e.kind !== "expense") return [e.date];
  const ids = e.payment ? e.payment.reports.map((r) => r.target_id) : e.item_id ? [e.item_id] : [];
  const days = new Set(ids.flatMap((id) => itemDays(items.get(id))));
  return days.size ? [...days].sort() : [e.date];
}

/** Where a closed booking's money stands, in words: refund received, refund pending, or none recorded. */
export function refundLine(p: Pick<CanonicalPayment, "received_local" | "pending_local">, fmt: (local: number) => string = fmtLocal): string {
  const m = t.money.spend.refunds;
  if (p.received_local > 0 && p.pending_local > 0) return m.partly(fmt(p.received_local), fmt(p.pending_local));
  if (p.received_local > 0) return m.received(fmt(p.received_local));
  if (p.pending_local > 0) return m.pending(fmt(p.pending_local));
  return m.none;
}

/**
 * Typed-in spends that look like a booking entered by hand as well (same payer, currency and amount within
 * 1%), so the page can warn before it's counted twice. Returns the typed-in spend's id → the booking spend.
 */
export function likelyDuplicates(expenses: readonly Expense[], booked: readonly SpendRow[]): Map<string, SpendRow> {
  const out = new Map<string, SpendRow>();
  for (const e of expenses) {
    if (e.kind !== "expense") continue;
    const twin = booked.find((b) => b.paid_by === e.paid_by && b.currency === e.currency && Math.abs(b.amount - e.amount) <= b.amount * 0.01);
    if (twin) out.set(e.id, twin);
  }
  return out;
}

export interface Transfer {
  from: Traveler;
  to: Traveler;
  /** Unrounded, in the currency of the balances it came from, so it matches the balance shown beside it. Mark paid records it to the cent; screens round it. */
  amount: number;
}

/** Balances smaller than ten cents of the local currency count as square. */
const SQUARE_LOCAL = 0.1;

/** Ten local cents in `cur` at the newest rate: the "square" threshold for balances in that currency. null when the newest rates have none for `cur`. */
export const squareIn = (cur: DisplayCurrency, latest: Rates): number | null => {
  const k = localPer(cur, latest);
  return k === undefined ? null : SQUARE_LOCAL / k;
};

/**
 * The fewest payments that square everyone up (greedy: largest debtor pays largest creditor; at most
 * n − 1 payments, and the fewest possible for three people). Amounts are unrounded (round only to print or
 * save); balances under `square` (default ten local cents, for local-currency balances; `squareIn` for another
 * currency) are ignored. The transfers add up to each person's balance (within that threshold).
 */
export function settleUp(bal: Map<Traveler, number>, SQUARE = SQUARE_LOCAL): Transfer[] {
  const debtors = [...bal].filter(([, v]) => v <= -SQUARE).map(([n, v]) => ({ n, v: -v }));
  const creditors = [...bal].filter(([, v]) => v >= SQUARE).map(([n, v]) => ({ n, v }));
  debtors.sort((a, b) => b.v - a.v);
  creditors.sort((a, b) => b.v - a.v);
  const out: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].v, creditors[j].v);
    if (pay >= SQUARE) out.push({ from: debtors[i].n, to: creditors[j].n, amount: pay });
    debtors[i].v -= pay;
    creditors[j].v -= pay;
    if (debtors[i].v < SQUARE) i++;
    if (creditors[j].v < SQUARE) j++;
  }
  return out;
}

/** A local-currency amount in `cur` at the given rates (an entry's lock, or the newest). Unrounded: round only to print. null when the rates have none for `cur`. */
export const inCur = (local: number, cur: DisplayCurrency, r: Rates): number | null => convert(local, cur, r) ?? null;

/** One entry in a currency: `value` null when it has none there (Q.3: unavailable). */
export interface RowValue {
  value: number | null;
  exact: boolean;
  estimate: boolean;
}

/**
 * One entry in the display currency, at the rate of its own date: its local value through its lock (`fx`,
 * the rates the server locked for its date; the card's rate when one was entered). So it's the exact
 * amount when it was paid (or the card charged) in that currency. With no lock yet (saved offline), the
 * newest rates `latest`, and `estimate` when its local value isn't locked either (shown ≈).
 *
 * Unavailable (`value: null`, roadmap Q.3, N4) when its lock has no rate for `cur`: a currency added to the trip after the entry was
 * locked. The newest rates are not used instead, since the entry was paid on its own day; the lock is never rewritten. In the trip's
 * own currency every locked entry has a value (its locked local amount), which is why `settleFigures` falls back to it.
 */
export function rowValue(e: Expense, cur: DisplayCurrency, latest: Rates): RowValue {
  if (e.currency === cur) return { value: e.amount, exact: true, estimate: false };
  if (e.charged_currency === cur && e.charged_amount != null && e.charged_amount > 0) return { value: e.charged_amount, exact: true, estimate: false };
  const local = expenseLocal(e, latest);
  return { value: local === undefined ? null : inCur(local, cur, e.fx ?? latest), exact: false, estimate: isEstimate(e) };
}

/**
 * The currency the money figures can be worked out in: `asked` (the viewer's) when every entry has a value in it at its own day's
 * rate and the newest rates have it (for the square threshold), else the trip's own currency, which every locked entry carries exactly.
 */
export function figuresCurrency(rows: readonly Expense[], asked: DisplayCurrency, latest: Rates): DisplayCurrency {
  const own = tripSettings().money.localCurrency;
  if (asked === own) return own;
  return squareIn(asked, latest) !== null && rows.every((e) => rowValue(e, asked, latest).value !== null) ? asked : own;
}

/** Settle up's figures (Q.3): in `cur`, which is `asked` unless some entry has no rate for it. */
export interface SettleFigures {
  /** the currency the figures are in */
  cur: DisplayCurrency;
  /** the currency the viewer chose; differs from `cur` when an entry has no rate for it on its own day */
  asked: DisplayCurrency;
  /** null when an entry has no value even in the trip's own currency (not locked, and no rate yet) */
  bal: Map<Traveler, number> | null;
  /** null with `bal`: who pays whom cannot be worked out, which is never "all square" */
  transfers: Transfer[] | null;
  squareAt: number;
}

/**
 * Balances and the payments that square everyone up, for every screen that shows them (Spend, Home). Debts are what was locked: an
 * entry's value in a currency it has no rate for is unavailable, so the figures are then in the trip's own currency rather than
 * partly converted; and an entry with no value at all makes them unavailable, never all square. `rows`: every entry the screen
 * shows (spends, booking payments, settle-up payments), so its totals are in the same currency.
 */
export function settleFigures(rows: readonly Expense[], travelers: readonly Traveler[], asked: DisplayCurrency, latest: Rates): SettleFigures {
  const cur = figuresCurrency(rows, asked, latest);
  const squareAt = squareIn(cur, latest) ?? SQUARE_LOCAL;
  const bal = balances(owing(rows), travelers, cur, latest);
  return { cur, asked, bal, transfers: bal && settleUp(bal, squareAt), squareAt };
}


/**
 * A value already in `cur`, without its sign. "whole": whole units, for totals and charts. "cents": for
 * money people actually pay each other (A$123.45, €12.50).
 */
export function fmtMoney(v: number, cur: ExpenseCurrency, precision: "whole" | "cents" = "whole"): string {
  const cents = precision === "cents";
  const n = Math.abs(v);
  return currencySymbol(cur) + n.toLocaleString(locale(), cents ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
}

/** "€1,250", "A$80", "US$12.50" in the currency it was paid in. */
export function fmtPaid(amount: number, cur: ExpenseCurrency): string {
  const sym = currencySymbol(cur);
  const whole = Number.isInteger(amount);
  return sym + amount.toLocaleString(locale(), { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

export const fmtLocal = (local: number) => `${tripSettings().money.localSymbol}${Math.round(Math.abs(local)).toLocaleString(locale())}`;

/** "split 3 ways", "Alex and Casey", "just Blair". */
export function splitLabel(split: Traveler[], all: Traveler[], shares?: Record<string, number> | null): string {
  if (shares) return t.money.spend.splitUneven;
  if (split.length === all.length && all.length > 1) return t.money.spend.splitWays(all.length);
  if (split.length === 1) return t.money.spend.forOne(split[0]);
  return t.money.spend.splitBetween(t.common.list(split));
}
