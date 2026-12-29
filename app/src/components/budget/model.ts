/**
 * Budget maths shared by BudgetPage parts. Rows are group totals (3 travelers) in local currency.
 *
 * Each line's expected cost is what's been paid plus what's still to pay:
 *   paid      = the known costs of the item's bookings in the app (D1, at each one's locked rate)
 *   remaining = an explicit booking balance at current planning FX, or the best other price
 *               (actual_local ?? latest price quote ?? est_local) for the share still unpriced.
 * So one traveler booking their own seat replaces only their share of the estimate, a booking
 * with no cost keeps the estimate for whoever it covers (unknown is not zero), and a booking for
 * €0 (points) is a real zero. Bookings and quotes are never copied into budget/budget.csv.
 * Totals, charts and the per-person headline all use the expected cost.
 *
 * INVARIANT (bookedCosts + computeBudget):
 *   1. The expected total never falls below what the known information supports: a traveler's
 *      share of the estimate is replaced by a fully paid booking or a known full booking price.
 *      A report without a cost never makes anyone "paid", so it can't hide a later known cost.
 *   2. No single payment is counted twice: paid amounts come from canonicalPayments
 *      (src/shared/payments.ts), the same list Spend settles up from. Re-reports of one ticket add a
 *      cost only for travelers not yet paid; the same ticket's full cost reported on two legs counts
 *      on the first leg only; a leg whose ticket was paid on another leg is €0 only for the travelers
 *      that payment covers.
 *   3. Paid counts cash actually spent, so a cancelled or replaced booking's payment stays until a
 *      refund is received. It adds to the line's cost without making anyone "covered".
 */
import { useMemo } from "react";
import { locale, t } from "@/i18n";
import { isRealReport, itemTravelers } from "@/lib/booked";
import type { BookingRefund, BookingReport, FxRates } from "@/shared/api";
import { convert, hasRate, localPer, ratesOf, toLocal } from "@/shared/fx";
import { canonicalPayments, paymentsByReport, reportCover, ticketKey, type PaymentOpts } from "@/shared/payments";
import type { Budget, ContentBundle } from "@/shared/schema";
import { currencySymbol, tripSettings, type CurrencyCode } from "@/shared/trip-settings";
import { partySize } from "@/lib/roster";
import { nameOfToken, rosterTokens } from "@/lib/roster";
import { idForm, idLeg } from "@/lib/spend";

export type Currency = CurrencyCode;

/** The budget's target per person (trip data, `money.target`), or undefined when the trip has none. */
export const budgetTarget = (): { amount: number; currency: Currency } | undefined => tripSettings().money.target;

/**
 * Other words a plan's budget.csv uses for the budget's own categories (W-F27): each reads as the category it means, so its label
 * is translated like the rest ("hotels" is Lodging, "experiences" Activities). The data keeps its own word.
 */
const CATEGORY_SYNONYMS: Record<string, string> = {
  hotel: "lodging",
  hotels: "lodging",
  accommodation: "lodging",
  stays: "lodging",
  experience: "activities",
  experiences: "activities",
  activity: "activities",
  tours: "activities",
  flight: "flights",
  meals: "food",
  restaurants: "food",
  transportation: "transport",
  visas: "visa",
  phone: "connectivity",
  sim: "connectivity",
};
/** The category a budget line's own word stands for (lower case), for its label. */
export const budgetCategoryKey = (c: string): string => {
  const k = c.trim().toLowerCase();
  return CATEGORY_SYNONYMS[k] ?? k;
};

export type CostSource = "actual" | "quote" | "estimate";

/** A live price quote normalised to a trip total in local currency (see lib/quotes.ts). */
export interface LiveQuote {
  local: number;
  /** ISO timestamp */
  at: string;
  who: string;
}

/** What an item's active bookings cost so far, and who they cover. */
export interface BookedCost {
  /** Known booking costs counted (local currency, locked rates). Undefined when no counted booking has a cost. */
  local?: number;
  /** Known unpaid balances at the current planning rate (a deposit's balance, or a booking paid on arrival). */
  remainingLocal?: number;
  /** Some of that balance is a booking with nothing paid yet (src/shared/to-pay.ts isPayLater). */
  hasPayLater?: boolean;
  /** Deposits with no known full price, offset against the still-estimated share. */
  unknownDepositLocal?: number;
  /**
   * Each unknown-total deposit and the still-unpriced travelers it covers (keys): together, deposits
   * offset at most each covered traveler's share of the remaining price, never anyone else's.
   */
  unknownDeposits?: { local: number; travelers: string[] }[];
  hasUnknownDeposit?: boolean;
  hasKnownBalance?: boolean;
  /** How many of the item's travelers it's for */
  of: number;
  /** ...a booking covers */
  covered: number;
  /** ...a booking with a known full price covers (their share of the estimate is replaced) */
  priced: number;
  /**
   * Known costs of bookings that don't say who they cover, on an item that isn't split per traveler
   * (a hotel room reported without names). They offset the estimate but never lower the line below it.
   */
  unspecifiedLocal?: number;
  /** Some booking doesn't say who it covers */
  unspecified?: boolean;
  /** ISO timestamp of the newest booking */
  at: string;
  who: string;
}

const nameKey = (n: string) => n.trim().toLowerCase();
const knownCost = (r: BookingReport) => r.cost_local != null && Number.isFinite(r.cost_local);

/**
 * Each item's real bookings → what's been paid (cancelled and replaced ones too) and who's covered (active ones only). See INVARIANT above.
 *
 * - Who a report covers: its `travelers` ("all" = everyone the item is for). On a transport leg a
 *   report that names nobody covers the whole leg (the form asks). On anything else (a hotel, a
 *   tour) it's "unspecified": its cost counts as paid but can't stand in for the whole estimate,
 *   since it may be one of two rooms. A report for nobody the item is for counts for nothing.
 * - Payments on an item: within one ticket, costed reports are taken widest first, and each adds
 *   its cost only if it covers a traveler not yet paid on that ticket (a re-reported seat on a
 *   whole-group ticket adds nothing; separate seats add up; partial overlaps add up, which errs high).
 * - Across items (a return ticket, SKILL 3a): a traveler covered on this item by a report of a
 *   ticket that has a counted payment covering that same traveler on another item is paid at €0
 *   here. When the same ticket's cost is reported on two items for the same people and amount,
 *   it's one payment: it counts on the first item (earliest leg date, then id) and €0 on the rest.
 */
export function bookedCosts(content: ContentBundle | undefined, reports: readonly BookingReport[] | undefined, latest?: FxRates | null, refunds?: readonly BookingRefund[]): Map<string, BookedCost> {
  const out = new Map<string, BookedCost>();
  const rates = planningRates(latest);
  // What a ticket's known-total deposits leave to pay, once, however many payments have gone towards it.
  // A payment that isn't a deposit on a ticket with a known total is its balance: nothing is left (src/shared/to-pay.ts).
  type TicketCash = { total?: { amount: number; currency: string }; cash: { cost: number; local: number; currency: string }[]; settled?: boolean };
  const noteCash = (t: TicketCash, r: BookingReport, local: number) => {
    if (r.cost != null) t.cash.push({ cost: r.cost, local, currency: r.currency ?? tripSettings().money.localCurrency });
    if (!r.is_deposit && (r.cost ?? 0) > 0) t.settled = true;
    if (r.is_deposit && !unknownDeposit(r) && r.total_cost != null && r.cost != null && (!t.total || r.total_cost > t.total.amount)) t.total = { amount: r.total_cost, currency: r.currency ?? tripSettings().money.localCurrency };
  };
  /**
   * What is left to pay on a ticket, in local currency at the planning rate. Undefined when that cannot be worked out (Q.3): a total in a
   * currency the planning rates have no rate for. `unknownDeposit` already treats such a deposit as one with no known total, so this
   * is a guard; the caller counts it as a balance not yet known, never as NaN or 0 owed.
   */
  const ticketOwed = ({ total, cash, settled }: TicketCash): number | undefined => {
    if (!total || settled) return 0;
    let paid = 0;
    for (const x of cash) {
      const v = x.currency === total.currency ? x.cost : convert(x.local, total.currency, rates);
      if (v === undefined) return undefined;
      paid += v;
    }
    const owed = toLocal(Math.max(0, total.amount - paid), total.currency, rates);
    return owed === undefined ? undefined : Math.round(owed * 100) / 100;
  };
  // A deposit whose full price is unknown, or is in a currency the planning rates have no rate for (Q.3: its balance cannot be worked
  // out, so it is treated the same way: it offsets the estimate instead of replacing it).
  const unknownDeposit = (r: BookingReport) => Boolean(r.is_deposit && (r.total_cost == null || !hasRate(r.currency ?? tripSettings().money.localCurrency, rates)));
  // The payments are grouped by account id (roadmap 3.16): two people with one display name never share a payment. A report from before ids is resolved through the roster.
  const everyone = rosterTokens();
  const named = new Map((reports ?? []).map((r) => [r.id, r]));
  const idReports = (reports ?? []).map((r) => idForm(r));
  const legs = new Map((content?.transport ?? []).map((l) => [l.id, l]));
  const opts: PaymentOpts = { everyone, leg: (id) => idLeg(legs.get(id)) };
  const payments = canonicalPayments(idReports, refunds, opts);
  const paymentOf = paymentsByReport(payments);
  // Net paid per item, at each payment's home (the first leg it was reported on).
  const paidAt = new Map<string, number>();
  for (const p of payments) if (p.local != null) paidAt.set(p.target_id, (paidAt.get(p.target_id) ?? 0) + (p.net_local as number));
  const real = [...idReports].filter(isRealReport).sort((a, b) => a.created_at.localeCompare(b.created_at));

  // Who each report covers on its own item (keys), or "unspecified" (hotel-style, no names).
  const forWhomOf = (id: string) => {
    const leg = legs.get(id);
    return everyone.length ? (leg ? itemTravelers(idLeg(leg), everyone) : [...everyone]) : ["*"];
  };
  const coverOf = (r: BookingReport) => reportCover(r, opts);
  // Ticket → item → travelers with a fully priced report there (for €0 on the ticket's other items).
  // A deposit with no full price leaves the other legs' estimates intact.
  const paidOn = new Map<string, Map<string, Set<string>>>();
  for (const r of real) {
    if (!knownCost(r) || unknownDeposit(r) || ticketKey(r).startsWith("id:")) continue;
    const c = coverOf(r);
    if (c.unspecified) continue;
    const byItem = paidOn.get(ticketKey(r)) ?? new Map<string, Set<string>>();
    const set = byItem.get(r.target_id) ?? new Set<string>();
    for (const k of c.who) set.add(k);
    byItem.set(r.target_id, set);
    paidOn.set(ticketKey(r), byItem);
  }
  const paidElsewhere = (ticket: string, item: string, k: string) =>
    [...(paidOn.get(ticket)?.entries() ?? [])].some(([other, who]) => other !== item && who.has(k));

  const byTarget = new Map<string, BookingReport[]>();
  for (const r of real) byTarget.set(r.target_id, [...(byTarget.get(r.target_id) ?? []), r]);

  for (const [id, rs] of byTarget) {
    const want = new Set(forWhomOf(id).map(nameKey));
    const covered = new Set<string>();
    const priced = new Set<string>();
    let touched = false; // something here is paid (possibly €0)
    let unspecifiedLocal: number | undefined;
    let remainingLocal = 0;
    let unknownDepositLocal = 0;
    const deposits: { local: number; who: string[] }[] = [];
    let hasUnknownDeposit = false;
    let hasKnownBalance = false;
    let hasPayLater = false;
    let unspecified = false;

    const tickets = new Map<string, BookingReport[]>();
    for (const r of rs) tickets.set(ticketKey(r), [...(tickets.get(ticketKey(r)) ?? []), r]);
    for (const [ticket, group] of tickets) {
      const ranked = group.map((r) => ({ r, ...coverOf(r) })).sort((a, z) => z.who.length - a.who.length);
      // Unnamed hotel-style reports: each distinct payment counts, never as anyone's share.
      const unnamed = ranked.filter((x) => x.unspecified);
      if (unnamed.length) {
        unspecified = true;
        const counted = new Set<unknown>();
        const onTicket: TicketCash = { cash: [] };
        for (const { r } of unnamed.filter((x) => knownCost(x.r))) {
          const payment = paymentOf.get(r.id);
          if (!payment || counted.has(payment)) continue;
          counted.add(payment);
          touched = true;
          hasUnknownDeposit ||= unknownDeposit(r);
          unspecifiedLocal = (unspecifiedLocal ?? 0) + (payment.local as number);
          noteCash(onTicket, r, payment.local as number);
        }
        const owedOrUnknown = ticketOwed(onTicket);
        if (owedOrUnknown === undefined) hasUnknownDeposit = true;
        const owed = owedOrUnknown ?? 0;
        hasKnownBalance ||= owed > 0;
        hasPayLater ||= owed > 0 && onTicket.cash.every((x) => x.cost === 0);
        remainingLocal += owed;
        if (owed > 0) unspecifiedLocal = (unspecifiedLocal ?? 0) + owed;
      }
      const named = ranked.filter((x) => !x.unspecified);
      for (const { who } of named) for (const k of who) covered.add(k);
      // Costed reports first (widest first): each pays for the travelers it covers that aren't paid yet.
      // Deposits and balance payments are their own payments, so they never count as a re-report.
      const paidHere = new Set<string>();
      const fullyPricedHere = new Set<string>();
      const counted = new Set<unknown>();
      const onTicket: TicketCash = { cash: [] };
      for (const { r, who } of named.filter((x) => knownCost(x.r))) {
        const payment = paymentOf.get(r.id);
        if (!payment || counted.has(payment)) continue;
        const fresh = who.filter((k) => !paidHere.has(k));
        if (!r.is_deposit && !fresh.length) continue; // a re-report of what's already counted
        counted.add(payment);
        if (!r.is_deposit) for (const k of who) paidHere.add(k);
        touched = true;
        if (payment.target_id === id) {
          noteCash(onTicket, r, payment.local as number);
          if (unknownDeposit(r)) {
            hasUnknownDeposit = true;
            unknownDepositLocal += payment.local as number;
            deposits.push({ local: payment.local as number, who });
          }
        }
        // A later leg shares a known full ticket price, but an unknown-total deposit cannot price it.
        if (!unknownDeposit(r)) for (const k of who) fullyPricedHere.add(k);
      }
      const owedOrUnknown = ticketOwed(onTicket);
      if (owedOrUnknown === undefined) hasUnknownDeposit = true;
      const owedOnTicket = owedOrUnknown ?? 0;
      remainingLocal += owedOnTicket;
      hasKnownBalance ||= owedOnTicket > 0;
      hasPayLater ||= owedOnTicket > 0 && onTicket.cash.every((x) => x.cost === 0);
      for (const k of fullyPricedHere) priced.add(k);
      // Covered here without a cost, but this ticket paid for them on another item: €0 here.
      for (const { who } of named.filter((x) => !knownCost(x.r)))
        for (const k of who)
          if (!priced.has(k) && paidElsewhere(ticket, id, k)) {
            priced.add(k);
            touched = true;
          }
    }
    const last = rs[rs.length - 1];
    const unknownDeposits = deposits.map((d) => ({ local: d.local, travelers: d.who.filter((k) => !priced.has(k)) }));
    const local = paidAt.get(id) ?? (touched ? 0 : undefined);
    out.set(id, { local, remainingLocal, unknownDepositLocal, unknownDeposits, hasUnknownDeposit, hasKnownBalance, hasPayLater, of: want.size, covered: covered.size, priced: priced.size, unspecifiedLocal, unspecified, at: last.created_at, who: named.get(last.id)?.user ?? last.user });
  }
  // Items with only cancelled or replaced bookings: the money was still spent, but nobody is covered.
  for (const [id, local] of paidAt) {
    if (out.has(id) || local <= 0) continue;
    const p = payments.find((x) => x.target_id === id);
    const of = new Set(forWhomOf(id).map(nameKey)).size;
    out.set(id, { local, of, covered: 0, priced: 0, at: p?.reports[0].created_at ?? "", who: p ? (nameOfToken(p.payer) ?? p.payer) : "" });
  }
  return out;
}

export interface Line {
  i: number;
  /** Hotel / experience / restaurant / transport id this line is for, if any. */
  itemId?: string;
  /** Expected cost (local currency): paid + rest. */
  cost: number;
  /** Where the price comes from: "actual" once every traveler's booking has a known cost, else the remaining price's source. */
  source: CostSource;
  /** Known booking costs so far (local currency). Undefined when no booking recorded a cost. */
  paid?: number;
  /** The estimate (or quote) still to pay, for travelers no priced booking covers. */
  rest: number;
  /** Where `rest` comes from */
  restSource: CostSource;
  /** Who the bookings cover, when the item has any */
  coverage?: { covered: number; priced: number; of: number };
  /** A booking doesn't say who it covers (hotel room without names): shown as partly booked */
  unspecified?: boolean;
  /** The estimate for the share already paid (for "paid vs estimated") */
  paidEst?: number;
  /** ISO date of the quote when source = quote */
  quotedOn?: string;
  /** Who entered the live quote, or who booked it */
  quotedBy?: string;
  /** Booked in the app (D1) for everyone it's for */
  booked?: boolean;
  /** Some, but not all, of its travelers have booked (or some bookings have no cost yet) */
  partly?: boolean;
  /** Why a partly paid line still has a balance: a deposit's known or estimated balance, or paid on arrival. */
  balanceKind?: "known" | "estimated" | "payLater";
  /** Booked at a known price but not paid yet (local currency, planning rate): in the line's cost, never in `paid`. */
  toPay?: number;
  category: string;
  item: string;
  city: string;
  date: string;
  est: number; // local currency
  actual?: number; // local currency
  status: string;
  notes: string;
  excluded: boolean;
}

/** How firm a price is: booked or paid (actual), a live quote, or still our estimate. */
export type Firmness = "booked" | "quoted" | "estimate";
const firmnessOfSource = (s: CostSource): Firmness => (s === "actual" ? "booked" : s === "quote" ? "quoted" : "estimate");
export const firmnessOf = (l: Line): Firmness => firmnessOfSource(l.source);
export type FirmSplit = Record<Firmness, number>;

/** One bar of the breakdown: a category or city, its total and how firm that total is (local currency, group). */
export interface Slice extends FirmSplit {
  /** category id or city ("" = whole trip) */
  key: string;
  local: number;
}

/** ISO timestamp -> the viewer's local calendar date "YYYY-MM-DD". */
const localDate = (ts: string) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const num = (s: string | undefined) => {
  const n = parseFloat((s ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Planning rates: the newest daily ECB rates the app has stored, by code (`rates`). With none stored yet there are no rates at
 * all (`none`): prices then show in the trip's own currency only, and the page says so. Money already paid uses the rate locked
 * on its record instead (shared/fx.ts).
 */
export interface PlanningRates {
  rates: Record<string, number>;
  /** Not today's ECB rates: the Worker's fallback to older stored ones, or none at all. */
  fallback: boolean;
  /** No rates at all. */
  none: boolean;
  /** The ECB business day they are from. */
  asOf?: string;
}
export function planningRates(latest?: FxRates | null): PlanningRates {
  const rates = ratesOf(latest);
  if (latest && Object.keys(rates).length) return { rates, fallback: latest.source !== "ecb", none: false, asOf: latest.rate_date };
  return { rates: {}, fallback: true, none: true, asOf: undefined };
}

/**
 * How the rate source publishes (Q.20). The Worker asks Frankfurter (worker/fx.ts), which serves the ECB's euro reference rates. The ECB:
 * "The reference rates are usually updated at around 16:00 CET every working day, except on TARGET closing days" (ecb.europa.eu, read
 * 2026-12-06). CET there is Frankfurt's clock, so summer time included: `Europe/Berlin`. Nothing at weekends; a date with none gets
 * the nearest earlier working day's (`rate_date`).
 * - A day's rates count as due two hours after 16:00 in Frankfurt (18:00): time for the source to pick them up and for the Worker's
 *   hourly refresh of today's rates (fxFor) on its five-minute timer.
 * - Weekends are exact: Saturday and Sunday never have rates of their own.
 * - TARGET closing days (1 January, Good Friday, Easter Monday, 1 May, 25 and 26 December) are not in a table: a working day's rates
 *   may be missing for up to two working days in a row (the longest run of closing days: Good Friday and Easter Monday, or 25 and 26
 *   December) before the rates count as old. A third missing working day is a source or refresh problem, and is said.
 */
const SOURCE_ZONE = "Europe/Berlin";
const DUE_HOUR = 18;
const MISSING_TOLERATED = 2;
const isWeekend = (iso: string) => [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** The newest working day whose rates are due by `now`: the newest rates the source could have published. */
export function newestDueRates(now: number): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: SOURCE_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(now))
      .map((p) => [p.type, p.value]),
  );
  let day = `${parts.year}-${parts.month}-${parts.day}`;
  if (Number(parts.hour) < DUE_HOUR) day = dayBefore(day);
  while (isWeekend(day)) day = dayBefore(day);
  return day;
}

/**
 * Whether the planning rates need saying (D.1, W-F3): "none" = no rates at all yet, "fallback" = older stored rates the Worker fell
 * back on, "old" = the newest rates the source could have published by `now` are missing (Q.20: more than two working days' worth,
 * see above), "current" = nothing to say, even on a weekend with Friday's rates. Under and over target can change sign between the two,
 * so the page says which it is using.
 */
export function ratesFreshness(r: { fallback: boolean; none?: boolean; asOf?: string }, now: number = Date.now()): "current" | "old" | "fallback" | "none" {
  if (r.none) return "none";
  if (r.fallback) return "fallback";
  if (!r.asOf) return "old";
  let missing = 0;
  for (let day = newestDueRates(now); day > r.asOf && missing <= MISSING_TOLERATED; day = dayBefore(day)) if (!isWeekend(day)) missing++;
  return missing > MISSING_TOLERATED ? "old" : "current";
}

/**
 * @param live latest live quote per item id (trip total, local currency)
 * @param booked each booked item's bookings (bookedCosts)
 */
export function computeBudget(b: Budget | undefined, live?: Map<string, LiveQuote>, latest?: FxRates | null, booked?: Map<string, BookedCost>) {
  const rates = planningRates(latest);
  const lines: Line[] = (b?.rows ?? []).map((r, i) => {
    const est = num(r.est_local) ?? 0;
    const actualCsv = num(r.actual_local);
    const itemId = r.item_id?.trim() || undefined;
    const lq = itemId ? live?.get(itemId) : undefined;
    const bk = itemId ? booked?.get(itemId) : undefined;
    // The best price without the app's bookings: a lump sum paid outside the app ?? live quote ?? estimate.
    const base =
      actualCsv !== undefined
        ? { cost: actualCsv, source: "actual" as const }
        : lq
          ? { cost: lq.local, source: "quote" as const, quotedOn: localDate(lq.at), quotedBy: lq.who }
          : { cost: est, source: "estimate" as const };
    const common = {
      i,
      itemId,
      category: r.category || "other",
      item: r.item ?? "",
      city: r.city ?? "",
      date: r.date ?? "",
      est,
      notes: r.notes ?? "",
      excluded: /^\s*EXCLUDED/i.test(r.notes ?? ""),
    };
    if (!bk || bk.of === 0) {
      return { ...common, ...base, actual: actualCsv, rest: base.cost, restSource: base.source, status: r.status || "idea", booked: false };
    }
    const full = bk.covered >= bk.of;
    const allPriced = bk.priced >= bk.of;
    // Whoever no priced booking covers still costs their share of the best other price, less what
    // bookings that don't say who they cover have paid (never below zero: they can't lower the line).
    const share = allPriced ? 0 : (base.cost * (bk.of - bk.priced)) / bk.of;
    // An unknown-total deposit stands in for at most its own travelers' share (A's deposit doesn't pay for B).
    // Each deposit is spread over its travelers; each traveler's deposits offset at most their own share.
    const depositOffset = (price: number) => {
      const perTraveler = new Map<string, number>();
      for (const d of bk.unknownDeposits ?? []) for (const k of d.travelers) perTraveler.set(k, (perTraveler.get(k) ?? 0) + d.local / d.travelers.length);
      let offset = 0;
      for (const v of perTraveler.values()) offset += Math.min(v, price / bk.of);
      return offset;
    };
    const rest = (bk.remainingLocal ?? 0) + Math.max(0, share - (bk.unspecifiedLocal ?? 0) - depositOffset(base.cost));
    // A booking with nothing paid yet records €0: that's not a payment (€0 on points is, with nothing left).
    const paid = bk.local === 0 && bk.hasPayLater ? undefined : bk.local;
    const cost = (paid ?? 0) + rest;
    const coverage = { covered: bk.covered, priced: bk.priced, of: bk.of };
    // Shown as booked when everyone's covered, or a hotel-style booking didn't say (the item's status says booked too).
    const isBooked = full || !!bk.unspecified;
    // The estimate for what's paid: priced travelers' shares, plus what unnamed bookings and unknown deposits stand in for.
    // Only the paid part of a priced share: a booked-but-unpaid price isn't "paid vs estimated" yet.
    const paidShare = paid && bk.remainingLocal ? paid / (paid + bk.remainingLocal) : 1;
    const estShare = ((est * bk.priced) / bk.of) * paidShare + Math.min((bk.unspecifiedLocal ?? 0) + depositOffset(est), allPriced ? 0 : (est * (bk.of - bk.priced)) / bk.of);
    const flags = {
      booked: isBooked,
      partly: rest > 0 && (bk.covered > 0 || paid !== undefined || !!bk.unspecified),
      balanceKind: bk.hasUnknownDeposit ? "estimated" as const : bk.hasPayLater && paid === undefined ? "payLater" as const : bk.hasKnownBalance ? "known" as const : undefined,
      toPay: bk.remainingLocal ? Math.round(bk.remainingLocal * 100) / 100 : undefined,
      unspecified: bk.unspecified || undefined,
      coverage,
      paidEst: paid !== undefined ? estShare : undefined,
      status: isBooked ? "booked" : r.status || "idea",
    };
    if (allPriced) {
      return { ...common, ...flags, cost, paid, actual: paid, rest, restSource: "actual" as const, source: "actual" as const, quotedOn: localDate(bk.at), quotedBy: bk.who };
    }
    // Partly paid (or booked without a cost yet): the line keeps its remaining price's source.
    return { ...common, ...flags, ...base, cost, paid, actual: paid ?? actualCsv, rest, restSource: base.source };
  });
  const inc = lines.filter((l) => !l.excluded);
  const exc = lines.filter((l) => l.excluded);
  const sum = (ls: Line[]) => ls.reduce((a, l) => a + l.cost, 0);
  const group = (ls: Line[], key: (l: Line) => string) => {
    const m = new Map<string, number>();
    ls.forEach((l) => m.set(key(l), (m.get(key(l)) ?? 0) + l.cost));
    return [...m].map(([label, local]) => ({ label, local })).sort((a, b) => b.local - a.local);
  };
  const split = (ls: Line[]): FirmSplit => {
    const f: FirmSplit = { booked: 0, quoted: 0, estimate: 0 };
    for (const l of ls) {
      // A partly booked line is booked for what's been paid and quoted/estimated for the rest.
      if (l.paid !== undefined && l.source !== "actual") {
        f.booked += l.paid;
        f[firmnessOfSource(l.restSource)] += l.rest;
      } else f[firmnessOf(l)] += l.cost;
    }
    return f;
  };
  const slices = (key: (l: Line) => string): Slice[] => {
    const m = new Map<string, Line[]>();
    for (const l of inc) m.set(key(l), [...(m.get(key(l)) ?? []), l]);
    return [...m]
      .map(([k, ls]) => ({ key: k, local: sum(ls), ...split(ls) }))
      .filter((x) => x.local > 0)
      .sort((a, b) => b.local - a.local);
  };
  const withActual = lines.filter((l) => l.actual !== undefined);
  // "N of M prices are real": bookable lines (linked to an item, or already paid/quoted).
  const bookable = inc.filter((l) => l.itemId || l.source !== "estimate");
  return {
    rates,
    lines,
    totalEst: sum(lines),
    targetEst: sum(inc),
    excludedEst: sum(exc),
    excluded: exc,
    /** Paid so far (group, local currency): known booking costs and lump sums paid outside the app. */
    actual: withActual.reduce((a, l) => a + (l.actual ?? 0), 0),
    /** What the paid part was estimated at (a partly paid line counts only the paid share) */
    actualEst: withActual.reduce((a, l) => a + (l.paidEst ?? l.est), 0),
    realCount: bookable.filter((l) => l.source !== "estimate").length,
    bookableCount: bookable.length,
    estimateTotal: inc.reduce((a, l) => a + l.est, 0),
    actualCount: withActual.length,
    /** Lines some, but not all, of whose travelers have a priced booking (a known balance is counted in `toPay` instead) */
    partlyCount: inc.filter((l) => l.partly && !l.toPay).length,
    /** Booked at a known price, not paid yet (group, local currency): committed, so in the expected total, never in `actual`. */
    toPay: inc.reduce((a, l) => a + (l.toPay ?? 0), 0),
    toPayCount: inc.filter((l) => l.toPay).length,
    byCategory: group(inc, (l) => l.category),
    byCity: group(inc, (l) => l.city || t.money.budget.wholeTrip),
    /** in-target total by how firm each price is (offset lines can make a part negative; charts clamp at 0) */
    firm: split(inc),
    categorySlices: slices((l) => l.category),
    citySlices: slices((l) => l.city),
    /** The group's target in local currency, or undefined when the trip has none or its currency has no rate. */
    targetLocal: (() => {
      const target = budgetTarget();
      const each = target && toLocal(target.amount, target.currency, rates);
      return each === undefined ? undefined : each * partySize();
    })(),
  };
}

export function useBudget(b: Budget | undefined, live?: Map<string, LiveQuote>, latest?: FxRates | null, booked?: Map<string, BookedCost>) {
  return useMemo(() => computeBudget(b, live, latest, booked), [b, live, latest, booked]);
}

/** A local-currency amount in `cur` at `rates`: "−XA$1,250", "€12.4k" (compact). In the trip's own currency when `rates` have none for `cur` (Q.3). */
export function money(local: number, cur: Currency, rates: { rates?: Readonly<Record<string, number>> }, compact = false) {
  const k = localPer(cur, rates);
  const v = k === undefined ? local : local / k;
  const sym = k === undefined ? tripSettings().money.localSymbol : currencySymbol(cur);
  const r = Math.round(Math.abs(v));
  const s = compact && r >= 10000 ? `${(r / 1000).toFixed(1)}k` : r.toLocaleString(locale());
  return `${v < 0 ? "−" : ""}${sym}${s}`;
}
