import { describe, expect, it } from "vitest";
import type { BookingReport, Expense, FxLock, FxRates } from "@/shared/api";
import { lockFx } from "@/shared/fx";
import type { IndexedItem } from "@/lib/items";
import { balances as balancesOrNull, bookingPayments, costDays, pairDebts as pairDebtsOrNull, type SpendRow, owing, type Transfer, fmtMoney, likelyDuplicates, paidAndShare as paidAndShareOrNull, rowValue, settleFigures, settleUp, squareIn as squareInOrNull, totalIn as totalInOrNull } from "./spend";

/** The figures where every row has a rate. Unavailable (null) is Q.3's own block at the end of this file. */
const known =
  <A extends unknown[], R>(f: (...a: A) => R | null | undefined) =>
  (...a: A): R => {
    const r = f(...a);
    if (r === null || r === undefined) throw new Error("unavailable");
    return r;
  };
const balances = known(balancesOrNull);
const pairDebts = known(pairDebtsOrNull);
const paidAndShare = known(paidAndShareOrNull);
const totalIn = known(totalInOrNull);
const squareIn = known(squareInOrNull);

/** The booking payments someone made for others too. */
const bookingSpends = (...args: Parameters<typeof bookingPayments>) => owing(bookingPayments(...args));

/** Transfers to the cent, as Mark paid records them. */
const rounded = (tf: Transfer[]) => tf.map((t) => ({ ...t, amount: Math.round(t.amount * 100) / 100 }));

describe("settle-up uses locked amounts", () => {
  const base = { kind: "expense", description: "x", category: "food", date: "2027-02-06", created_by: "Alex", created_at: "" } as const;
  it("prefers amount_local over today's rate", () => {
    const e: Expense = { ...base, id: "ex-1", paid_by: "Alex", amount: 100, currency: "AUD", split: ["Alex", "Blair"], amount_local: 460 };
    const bal = balances([e], ["Alex", "Blair"], "EUR", { rates: { AUD: 9, USD: 9, CAD: 9 } });
    expect(bal.get("Blair")).toBe(-230);
  });
  it("estimates an unsynced spend at the newest rate", () => {
    const e: Expense = { ...base, id: "ex-2", paid_by: "Alex", amount: 10, currency: "CAD", split: ["Blair"] };
    expect(balances([e], ["Alex", "Blair"], "EUR", { rates: { AUD: 4, USD: 7, CAD: 5 } }).get("Blair")).toBe(-50);
  });
});

describe("bookings count in settle-up", () => {
  const everyone = ["Alex", "Blair", "Casey"];
  const hotel = { id: "ch-novotel", kind: "hotel", name_en: "Novotel Lisbon", href: "", item: {} } as unknown as IndexedItem;
  const leg = { id: "tr-out", kind: "transport", name_en: "", href: "", item: { from_city: "faraway", to_city: "lisbon", travelers: "Blair, Casey" } } as unknown as IndexedItem;
  const items = new Map([
    [hotel.id, hotel],
    [leg.id, leg],
  ]);
  const report = (b: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: hotel.id, user: "Blair", provider: "Trip.com", created_at: "2027-01-10T09:00:00Z", ...b });

  it("splits a hotel one person paid between everyone, at the locked rate", () => {
    const rows = bookingSpends([report({ cost: 985.72, currency: "AUD", cost_local: 4586.26, paid_on: "2027-01-10" })], items, everyone);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paid_by: "Blair", split: everyone, category: "lodging", date: "2027-01-10", description: "Novotel Lisbon", booking_id: "bk-1" });
    const bal = balances(rows, everyone, "EUR", { rates: { AUD: 1, USD: 1, CAD: 1 } });
    expect(bal.get("Alex")).toBeCloseTo(-1528.75, 2);
    // €4,586.26 / 3 = 1,528.753…: no longer rounded to €1,529 each (€0.49 more than owed between them).
    expect(rounded(settleUp(bal))).toEqual([
      { from: "Alex", to: "Blair", amount: 1528.75 },
      { from: "Casey", to: "Blair", amount: 1528.75 },
    ]);
    // In AUD it's the A$985.72 that was paid, a third each, whatever today's rate is.
    const aud = balances(rows, everyone, "AUD", { rates: { AUD: 9, USD: 9, CAD: 9 } });
    expect(aud.get("Blair")).toBeCloseTo((985.72 * 2) / 3, 9);
  });

  it("leaves out a booking that only covers the person who paid", () => {
    expect(bookingSpends([report({ target_id: leg.id, travelers: "Blair", cost: 1354.9, currency: "AUD" })], items, everyone)).toEqual([]);
  });

  it("splits a leg between the people it's for when the booking names nobody", () => {
    const [row] = bookingSpends([report({ target_id: leg.id, cost: 2000, currency: "AUD" })], items, everyone);
    expect(row.split).toEqual(["Blair", "Casey"]);
    expect(row.category).toBe("transport");
  });

  it("an expected amount (pay later) never counts in settle up until it's marked paid", () => {
    const owed = report({ cost: 0, cost_local: 0, currency: "EUR", is_deposit: true, total_cost: 790, travelers: "all" });
    expect(bookingPayments([owed], items, everyone)).toEqual([]);
    expect([...balances(bookingSpends([owed], items, everyone), everyone, "EUR", { rates: { AUD: 1, USD: 1, CAD: 1 } }).values()].every((v) => v === 0)).toBe(true);
    // Marked paid (by Casey, €812.40 with the minibar): now it splits like any hotel.
    const paid = { ...owed, cost: 812.4, cost_local: 812.4, is_deposit: false, total_cost: null, paid_by: "Casey" };
    const bal = balances(bookingSpends([paid], items, everyone), everyone, "EUR", { rates: { AUD: 1, USD: 1, CAD: 1 } });
    expect(bal.get("Casey")).toBeCloseTo(541.6, 2);
    expect(bal.get("Alex")).toBeCloseTo(-270.8, 2);
  });

  it("skips bookings with no cost and costs paid by someone outside the group", () => {
    const rows = bookingSpends([report({ cost: null }), report({ user: "Mum", cost: 50, currency: "CAD" })], items, everyone);
    expect(rows).toEqual([]);
  });

  it("flags a spend typed in for the same booking", () => {
    const booked = bookingSpends([report({ cost: 985.72, currency: "AUD" })], items, everyone);
    const typed: Expense = { id: "ex-9", kind: "expense", paid_by: "Blair", amount: 985.72, currency: "AUD", description: "Hotel", category: "lodging", date: "2027-01-10", split: everyone, created_by: "Blair", created_at: "" };
    expect(likelyDuplicates([typed], booked).get("ex-9")?.booking_id).toBe("bk-1");
    expect(likelyDuplicates([{ ...typed, amount: 120 }], booked).size).toBe(0);
  });
});

/**
 * A worked example, checked by hand. Every value has a date and converts at that date's rate (EUR per unit):
 *
 *   rates        date         AUD   USD   CAD
 *   booking day  2027-01-22   4.4   7.0   5.0
 *   day A        2027-02-08   4.6   7.1   5.2
 *   day B        2027-02-12   4.8   7.2   5.0
 *   today        2027-02-14   4.5   7.0   4.9   (the footer's reference rate; Mark paid locks to it)
 *
 *   entry                          date  paid by  EUR (locked)  AUD (its date)  split         AUD per head
 *   dinner €690                    A     Alex    690           150             all three     50
 *   taxi A$31.20                   A     Blair     143.52        31.20 (paid)    Alex, Blair   15.60
 *   tickets US$90                  B     Casey    648           135             all three     45
 *   room A$500 (booking)           10-30 Casey    2,200         500 (paid)      Alex, Blair   250
 *   Alex's own flight (booking)  10-30 Alex    3,054         694.09          Alex only    (owes nobody: no transfer;
 *                                                                                              counts toward his spending)
 *   cancelled + refunded booking         Blair     0 net         —               —             (left out)
 *   Blair paid Alex back €96       B     Blair     96            20              Alex         20
 *
 *   AUD balances: Alex 150 − 50 − 15.60 − 45 − 250 − 20 = −230.60
 *                 Blair  31.20 − 50 − 15.60 − 45 − 250 + 20 = −309.40
 *                 Casey 135 + 500 − 50 − 45              = +540.00   (sum 0)
 *   EUR balances: Alex 690 − 230 − 71.76 − 216 − 1,100 − 96 = −1,023.76
 *                 Blair  143.52 − 230 − 71.76 − 216 − 1,100 + 96 = −1,378.24
 *                 Casey 648 + 2,200 − 230 − 216                = +2,402      (sum 0)
 *   (The old rule, the EUR ledger at today's 4.5, said Casey is owed A$533.78, not the A$540 he paid out.)
 */
describe("worked example: each entry at its own date's rate", () => {
  const everyone = ["Alex", "Blair", "Casey"];
  const room = { id: "wk-room", kind: "hotel", name_en: "Stonebridge room", href: "", item: {} } as unknown as IndexedItem;
  const flight = { id: "tr-home", kind: "transport", name_en: "", href: "", item: { from_city: "maplefield", to_city: "faraway", travelers: "all" } } as unknown as IndexedItem;
  const items = new Map([
    [room.id, room],
    [flight.id, flight],
  ]);
  const day = (date: string, aud: number, usd: number, cad: number): FxRates => ({ date, rate_date: date, rates: { AUD: aud, USD: usd, CAD: cad }, source: "ecb" });
  const BOOKED = day("2027-01-22", 4.4, 7.0, 5.0);
  const A = day("2027-02-08", 4.6, 7.1, 5.2);
  const B = day("2027-02-12", 4.8, 7.2, 5.0);
  const TODAY = day("2027-02-14", 4.5, 7.0, 4.9);
  const latest = { rates: { ...TODAY.rates } };
  const lock = (r: FxRates): FxLock => ({ ...r, card: null });
  /** A spend as the server saves it: locked to its date's rates (worker/expenses.ts). */
  const ex = (e: Partial<Expense> & Pick<Expense, "id" | "paid_by" | "amount" | "currency" | "split">, r: FxRates): Expense => {
    const { fx, local } = lockFx(r, e.amount, e.currency, e);
    return { kind: "expense", description: e.id, category: "food", date: r.date, created_by: e.paid_by, created_at: `${r.date}T12:00:00Z`, amount_local: local, fx, ...e };
  };
  const expenses: Expense[] = [
    ex({ id: "ex-dinner", paid_by: "Alex", amount: 690, currency: "EUR", split: everyone }, A),
    ex({ id: "ex-taxi", paid_by: "Blair", amount: 31.2, currency: "AUD", split: ["Alex", "Blair"] }, A),
    ex({ id: "ex-tickets", paid_by: "Casey", amount: 90, currency: "USD", split: everyone }, B),
    ex({ id: "ex-back", kind: "payment", paid_by: "Blair", amount: 96, currency: "EUR", split: ["Alex"] }, B),
  ];
  const report = (b: Partial<BookingReport> & Pick<BookingReport, "id">): BookingReport => ({ target_id: room.id, user: "Casey", provider: "Trip.com", created_at: "2027-01-22T09:00:00Z", paid_on: "2027-01-22", ...b });
  const reports: BookingReport[] = [
    report({ id: "bk-room", confirmation_ref: "R1", travelers: "Alex, Blair", cost: 500, currency: "AUD", cost_local: 2200, fx: lock(BOOKED) }),
    // The same payment reported again (same ticket, payer and money): one payment, counted once.
    report({ id: "bk-room-again", confirmation_ref: "R1", travelers: "Alex, Blair", cost: 500, currency: "AUD", cost_local: 2200, fx: lock(BOOKED), created_at: "2027-01-23T09:00:00Z" }),
    report({ id: "bk-flight", target_id: flight.id, user: "Alex", confirmation_ref: "F1", travelers: "Alex", cost: 3054, currency: "EUR", cost_local: 3054, fx: lock(BOOKED) }),
    report({ id: "bk-gone", user: "Blair", confirmation_ref: "X1", cost: 800, currency: "EUR", cost_local: 800, fx: lock(BOOKED), status: "cancelled" }),
  ];
  const refunds = [{ id: "rf-1", booking_id: "bk-gone", status: "received" as const, amount: 800, currency: "EUR", amount_local: 800, user: "Blair", created_at: "2027-01-24T00:00:00Z" }];
  const booked = bookingSpends(reports, items, everyone, refunds);
  const list = [...expenses, ...booked];
  const spends = list.filter((e) => e.kind === "expense");
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, v) => a + v, 0);

  it("locks each spend to its own date's rate", () => {
    expect(expenses.map((e) => e.amount_local)).toEqual([690, 143.52, 648, 96]);
    expect(booked.map((b) => [b.paid_by, b.amount_local, b.split])).toEqual([["Casey", 2200, ["Alex", "Blair"]]]);
  });

  it("shows each row at its date's rate: exact when paid in the viewed currency", () => {
    const [dinner, taxi, tickets, back] = expenses;
    expect(rowValue(dinner, "AUD", latest).value).toBeCloseTo(150, 9); // 690 / 4.6 (day A), not 690 / 4.5 (today)
    expect(rowValue(taxi, "AUD", latest)).toEqual({ value: 31.2, exact: true, estimate: false });
    expect(rowValue(tickets, "AUD", latest).value).toBeCloseTo(135, 9); // 648 / 4.8 (day B)
    expect(rowValue(tickets, "USD", latest)).toEqual({ value: 90, exact: true, estimate: false });
    expect(rowValue(back, "AUD", latest).value).toBeCloseTo(20, 9); // a payment has a date too: 96 / 4.8
    expect(rowValue(booked[0], "AUD", latest)).toEqual({ value: 500, exact: true, estimate: false });
    expect(rowValue(booked[0], "USD", latest).value).toBeCloseTo(2200 / 7, 9); // the booking day's rate
    expect(rowValue(tickets, "EUR", latest)).toEqual({ value: 648, exact: false, estimate: false });
    // What the card charged, when that's the viewer's currency (its rate becomes the lock's).
    const carded = ex({ id: "ex-card", paid_by: "Alex", amount: 690, currency: "EUR", charged_amount: 151.2, charged_currency: "AUD", split: everyone }, A);
    expect(rowValue(carded, "AUD", latest)).toEqual({ value: 151.2, exact: true, estimate: false });
    // Not synced yet (no lock): today's rate, and said so.
    expect(rowValue({ ...tickets, amount_local: null, fx: null }, "AUD", latest)).toEqual({ value: (90 * 7) / 4.5, exact: false, estimate: true });
  });

  it("adds totals up from the rows, in every currency", () => {
    expect(totalIn(spends, "AUD", latest)).toBeCloseTo(150 + 31.2 + 135 + 500, 9); // A$816.20
    expect(totalIn(spends, "EUR", latest)).toBeCloseTo(690 + 143.52 + 648 + 2200, 9); // €3,681.52
    expect(totalIn(spends, "USD", latest)).toBeCloseTo(690 / 7.1 + 143.52 / 7.1 + 90 + 2200 / 7, 9); // US$521.68
  });

  it("balances to the cent in AUD and EUR, and sum to zero in every currency", () => {
    const aud = balances(list, everyone, "AUD", latest);
    expect(aud.get("Alex")).toBeCloseTo(-230.6, 9);
    expect(aud.get("Blair")).toBeCloseTo(-309.4, 9);
    expect(aud.get("Casey")).toBeCloseTo(540, 9);
    const local = balances(list, everyone, "EUR", latest);
    expect(local.get("Alex")).toBeCloseTo(-1023.76, 9);
    expect(local.get("Blair")).toBeCloseTo(-1378.24, 9);
    expect(local.get("Casey")).toBeCloseTo(2402, 9);
    // USD: Casey 90 − 30 + 2,200/7 − (690/7.1)/3 = 341.891…
    expect(balances(list, everyone, "USD", latest).get("Casey")).toBeCloseTo(90 - 30 + 2200 / 7 - 690 / 7.1 / 3, 9);
    for (const cur of ["AUD", "USD", "CAD", "EUR"] as const) expect(sum(balances(list, everyone, cur, latest))).toBeCloseTo(0, 9);
  });

  it("totals what each person paid and their share entry by entry, payments left out", () => {
    const per = paidAndShare(list, everyone, "AUD", latest);
    expect(per.get("Alex")).toEqual({ paid: expect.closeTo(150, 9), share: expect.closeTo(50 + 15.6 + 45 + 250, 9) });
    expect(per.get("Blair")).toEqual({ paid: expect.closeTo(31.2, 9), share: expect.closeTo(360.6, 9) });
    expect(per.get("Casey")).toEqual({ paid: expect.closeTo(635, 9), share: expect.closeTo(95, 9) });
    // paid − share is each balance before the A$20 payment back; the shares add up to the total.
    expect((per.get("Blair")?.paid ?? 0) - (per.get("Blair")?.share ?? 0)).toBeCloseTo(-329.4, 9);
    expect([...per.values()].reduce((a, p) => a + p.share, 0)).toBeCloseTo(totalIn(spends, "AUD", latest), 9);
  });

  it("settles up in the viewed currency, matching the balances", () => {
    expect(rounded(settleUp(balances(list, everyone, "AUD", latest), squareIn("AUD", latest)))).toEqual([
      { from: "Blair", to: "Casey", amount: 309.4 },
      { from: "Alex", to: "Casey", amount: 230.6 },
    ]);
    expect(rounded(settleUp(balances(list, everyone, "EUR", latest)))).toEqual([
      { from: "Blair", to: "Casey", amount: 1378.24 },
      { from: "Alex", to: "Casey", amount: 1023.76 },
    ]);
    const usd = settleUp(balances(list, everyone, "USD", latest), squareIn("USD", latest));
    expect(usd.map((t) => fmtMoney(t.amount, "USD", "cents"))).toEqual(["US$196.10", "US$145.79"]);
  });

  /** Mark paid as SpendPage does it: the transfer to the cent, in the viewed currency, dated today; the server locks it to today's rate. */
  const markPaid = (tf: Transfer[], cur: Expense["currency"]) =>
    tf.map((t, i) => ex({ id: `ex-pay${i}`, kind: "payment", paid_by: t.from, amount: Math.round(t.amount * 100) / 100, currency: cur, split: [t.to] }, TODAY));

  for (const cur of ["AUD", "USD", "CAD", "EUR"] as const) {
    it(`Mark paid in ${cur} leaves everyone at 0.00 in ${cur}`, () => {
      const square = squareIn(cur, latest);
      const paid = markPaid(settleUp(balances(list, everyone, cur, latest), square), cur);
      const after = balances([...list, ...paid], everyone, cur, latest);
      expect([...after.values()]).not.toHaveLength(0);
      for (const v of after.values()) expect(Math.abs(v)).toBeLessThan(0.01);
      expect([...after.values()]).not.toHaveLength(0);
      for (const v of after.values()) expect(fmtMoney(v, cur, "cents")).toBe(fmtMoney(0, cur, "cents"));
      expect(settleUp(after, square)).toEqual([]);
    });
  }

  it("a EUR payment of the AUD amount × today's rate squares AUD the same way (what Mark paid's lock amounts to)", () => {
    const tf = settleUp(balances(list, everyone, "AUD", latest), squareIn("AUD", latest));
    const paid = tf.map((t, i) => ex({ id: `ex-local${i}`, kind: "payment", paid_by: t.from, amount: Math.round(t.amount * TODAY.rates.AUD * 100) / 100, currency: "EUR", split: [t.to] }, TODAY));
    expect(paid.map((p) => p.amount)).toEqual([1392.3, 1037.7]);
    const settled = [...balances([...list, ...paid], everyone, "AUD", latest).values()];
    expect(settled).not.toHaveLength(0);
    for (const v of settled) expect(Math.abs(v)).toBeLessThan(0.005);
  });

  it("settling in AUD leaves the rate difference showing in EUR (the footer says so)", () => {
    const paid = markPaid(settleUp(balances(list, everyone, "AUD", latest), squareIn("AUD", latest)), "AUD");
    // Paid back at today's 4.5 what was owed at 4.4–4.8: in EUR, Blair paid 1,392.30 of 1,378.24 owed, Alex 1,037.70 of 1,023.76.
    const local = balances([...list, ...paid], everyone, "EUR", latest);
    expect(local.get("Blair")).toBeCloseTo(14.06, 9);
    expect(local.get("Alex")).toBeCloseTo(13.94, 9);
    expect(local.get("Casey")).toBeCloseTo(-28, 9);
    expect(sum(local)).toBeCloseTo(0, 9);
  });
});

describe("payer-only costs count toward the person's own spending, never toward Settle up", () => {
  const everyone = ["Alex", "Blair", "Casey"];
  const hotel = { id: "ch-novotel", kind: "hotel", name_en: "Novotel Lisbon", href: "", item: {} } as unknown as IndexedItem;
  const out = { id: "tr-out", kind: "transport", name_en: "", href: "", item: { from_city: "faraway", to_city: "lisbon", travelers: "Blair, Casey" } } as unknown as IndexedItem;
  const hillfield = { id: "wk-hillfield", kind: "experience", name_en: "Hillfield Movie Set", href: "", item: {} } as unknown as IndexedItem;
  const items = new Map([hotel, out, hillfield].map((i) => [i.id, i]));
  const lock = (aud: number): FxLock => ({ date: "2027-01-10", rate_date: "2027-01-10", rates: { AUD: aud, USD: 7, CAD: 5 }, source: "ecb", card: null });
  const rep = (b: Partial<BookingReport> & Pick<BookingReport, "id">): BookingReport => ({ target_id: hotel.id, user: "Blair", provider: "Trip.com", created_at: "2027-01-10T09:00:00Z", paid_on: "2027-01-10", ...b });
  // As in production: Blair paid the Lisbon room for all three, Blair and Casey each paid their own flight,
  // Alex paid his own Hillfield ticket. Locked rates kept simple (AUD 4.6 EUR), so €1,574 is A$342.17.
  const reports = [
    rep({ id: "bk-hotel", cost: 985.72, currency: "AUD", cost_local: 4534.31, fx: lock(4.6) }),
    rep({ id: "bk-blair", target_id: out.id, confirmation_ref: "EV7", travelers: "Blair", cost: 1354.9, currency: "AUD", cost_local: 6232.54, fx: lock(4.6) }),
    rep({ id: "bk-casey", target_id: out.id, user: "Casey", confirmation_ref: "EV3", travelers: "Casey", cost: 1254.9, currency: "AUD", cost_local: 5772.54, fx: lock(4.6) }),
    rep({ id: "bk-hillfield", target_id: hillfield.id, user: "Alex", provider: "Hillfield App", travelers: "Alex", cost: 1574, currency: "EUR", cost_local: 1574, fx: lock(4.6) }),
  ];
  // And a coffee Alex typed in for himself.
  const coffee: Expense = { id: "ex-coffee", kind: "expense", paid_by: "Alex", amount: 46, currency: "EUR", amount_local: 46, fx: lock(4.6), description: "Coffee", category: "food", date: "2027-02-08", split: ["Alex"], created_by: "Alex", created_at: "" };
  const latest = { rates: { AUD: 4.5, USD: 7, CAD: 5 } };
  const all = [coffee, ...bookingPayments(reports, items, everyone)];
  const sharedOnly = [coffee, ...bookingSpends(reports, items, everyone)];

  it("lists every payment, the payer-only ones too; bookingSpends keeps only the shared one", () => {
    expect(all.map((r) => [r.paid_by, r.split.join("+"), r.amount])).toEqual([
      ["Alex", "Alex", 46],
      ["Blair", "Alex+Blair+Casey", 985.72],
      ["Blair", "Blair", 1354.9],
      ["Casey", "Casey", 1254.9],
      ["Alex", "Alex", 1574],
    ]);
    expect(bookingSpends(reports, items, everyone).map((r) => r.amount)).toEqual([985.72]);
  });

  it("each person's spending includes their own costs, in AUD to the cent", () => {
    const per = paidAndShare(all, everyone, "AUD", latest);
    const room = 985.72 / 3; // 328.573…
    // Alex: a third of the room + his coffee (€46 / 4.6 = A$10) + his Hillfield ticket (€1,574 / 4.6 = A$342.17).
    expect(per.get("Alex")?.share).toBeCloseTo(room + 10 + 1574 / 4.6, 9);
    expect(per.get("Blair")?.share).toBeCloseTo(room + 1354.9, 9);
    expect(per.get("Casey")?.share).toBeCloseTo(room + 1254.9, 9);
    expect(Math.round((per.get("Alex")?.share ?? 0) * 100) / 100).toBe(680.75);
    expect(Math.round((per.get("Blair")?.share ?? 0) * 100) / 100).toBe(1683.47);
    expect(Math.round((per.get("Casey")?.share ?? 0) * 100) / 100).toBe(1583.47);
    // "Everyone's spending" is the sum of everyone's spending: A$3,947.69.
    const total = totalIn(all, "AUD", latest);
    expect(total).toBeCloseTo([...per.values()].reduce((a, p) => a + p.share, 0), 9);
    expect(Math.round(total * 100) / 100).toBe(3947.69);
  });

  it("makes no transfer: Settle up is exactly what it is without them", () => {
    // A payer-only cost nets to zero in a balance (paid v, owes v)…
    const raw = balances(all, everyone, "AUD", latest);
    const without = balances(sharedOnly, everyone, "AUD", latest);
    for (const n of everyone) expect(raw.get(n)).toBeCloseTo(without.get(n) ?? NaN, 9);
    // …and Spend leaves them out of the balances, so Settle up is identical to the cent.
    const withOwn = balances(owing(all), everyone, "AUD", latest);
    expect(owing(all).map((r) => r.id)).toEqual(sharedOnly.filter((r) => r.id !== "ex-coffee").map((r) => r.id));
    expect(rounded(settleUp(withOwn, squareIn("AUD", latest)))).toEqual([
      { from: "Alex", to: "Blair", amount: 328.57 },
      { from: "Casey", to: "Blair", amount: 328.57 },
    ]);
    expect(settleUp(withOwn, squareIn("AUD", latest))).toEqual(settleUp(without, squareIn("AUD", latest)));
  });

  it("a typed-in copy of a payer-only booking is flagged as a likely double count", () => {
    const typed: Expense = { ...coffee, id: "ex-flight", paid_by: "Blair", created_by: "Blair", amount: 1354.9, currency: "AUD", split: ["Blair"] };
    expect(likelyDuplicates([typed], bookingPayments(reports, items, everyone)).get("ex-flight")?.booking_id).toBe("bk-blair");
  });
});

describe("settle-up rounding", () => {
  it("never asks for more than is owed (was: €1.50 + €1.50 rounded to €2 + €2 for a €3 balance)", () => {
    const tf = settleUp(new Map([["Alex", 3], ["Blair", -1.5], ["Casey", -1.5]]));
    // Before: [{ Blair → Alex €2 }, { Casey → Alex €2 }], €4 for a €3 balance.
    expect(tf).toEqual([
      { from: "Blair", to: "Alex", amount: 1.5 },
      { from: "Casey", to: "Alex", amount: 1.5 },
    ]);
  });
  it("calls balances under ten cents square", () => {
    expect(settleUp(new Map([["Alex", 0.08], ["Blair", -0.04], ["Casey", -0.04]]))).toEqual([]);
    expect(settleUp(new Map([["Alex", 0.4], ["Blair", -0.2], ["Casey", -0.2]]))).toEqual([
      { from: "Blair", to: "Alex", amount: 0.2 },
      { from: "Casey", to: "Alex", amount: 0.2 },
    ]);
  });
  it("uses ten cents in the viewed currency", () => {
    const r = { rates: { AUD: 1.1, USD: 1.7, CAD: 1.2 } };
    expect(squareIn("AUD", r)).toBeCloseTo(0.1 / 1.1, 9);
    expect(settleUp(new Map([["Alex", 0.05], ["Blair", -0.05]]), squareIn("AUD", r))).toEqual([]);
    expect(settleUp(new Map([["Alex", 0.12], ["Blair", -0.12]]), squareIn("AUD", r))).toEqual([{ from: "Blair", to: "Alex", amount: 0.12 }]);
  });
});

describe("settle-up transfers to the cent", () => {
  /** What each person nets from a list of transfers (+ receives, - pays). */
  const net = (tf: Transfer[]) => {
    const m = new Map<string, number>();
    for (const t of tf) {
      m.set(t.from, (m.get(t.from) ?? 0) - t.amount);
      m.set(t.to, (m.get(t.to) ?? 0) + t.amount);
    }
    return m;
  };
  const cents = (n: number) => Math.round(n * 100);

  it("a 100.00 spend split three ways: the rounded transfers sum to zero and settle every balance to the cent", () => {
    const everyone = ["Alex", "Blair", "Casey"];
    const paid: Expense = { id: "ex-100", kind: "expense", description: "x", category: "food", date: "2027-02-06", created_by: "Alex", created_at: "", paid_by: "Alex", amount: 100, currency: "EUR", split: everyone, amount_local: 100 };
    const bal = balances([paid], everyone, "EUR", { rates: { AUD: 1, USD: 1, CAD: 1 } });
    const tf = rounded(settleUp(bal));
    expect(tf).toEqual([
      { from: "Blair", to: "Alex", amount: 33.33 },
      { from: "Casey", to: "Alex", amount: 33.33 },
    ]);
    const after = net(tf);
    expect(cents([...after.values()].reduce((a, v) => a + v, 0))).toBe(0);
    for (const n of everyone) expect(Math.abs((after.get(n) ?? 0) - (bal.get(n) ?? 0))).toBeLessThanOrEqual(0.01);
  });

  it("any mix of balances that sum to zero is settled by transfers that sum to zero, each person within a cent", () => {
    const cases: [string, number][][] = [
      [["A", 66.6667], ["B", -33.3333], ["C", -33.3334]],
      [["A", 50.005], ["B", 0.005], ["C", -25.0025], ["D", -25.0075]],
      [["A", 12.34], ["B", -4.115], ["C", -4.115], ["D", -4.11]],
    ];
    for (const c of cases) {
      const bal = new Map(c);
      const tf = rounded(settleUp(bal));
      const after = net(tf);
      expect(cents([...after.values()].reduce((a, v) => a + v, 0))).toBe(0);
      expect(bal).not.toHaveLength(0);
      for (const [n, v] of bal) expect(Math.abs((after.get(n) ?? 0) - v)).toBeLessThanOrEqual(0.01 * (c.length - 1));
    }
  });
});

describe("the days a cost is for", () => {
  const row = (over: Partial<SpendRow>): SpendRow => ({ id: "x", kind: "expense", paid_by: "Alex", amount: 300, currency: "EUR", description: "", category: "other", date: "2027-01-10", split: ["Alex"], created_by: "Alex", created_at: "", ...over });
  const item = (id: string, fields: object) => [id, { id, kind: "hotel", name_en: id, href: "", item: fields } as unknown as IndexedItem] as const;
  const items = new Map([
    item("ch-hotel", { check_in: "2027-02-07", check_out: "2027-02-10" }),
    item("tr-out", { date: "2027-02-06" }),
    item("tr-home", { date: "2027-02-20" }),
    item("ch-undated", {}),
  ]);
  const paidFor = (...ids: string[]) => ({ reports: ids.map((target_id) => ({ target_id })) }) as unknown as SpendRow["payment"];

  it("a hotel booking belongs to its nights, not the day it was paid", () => {
    expect(costDays(row({ payment: paidFor("ch-hotel") }), items)).toEqual(["2027-02-07", "2027-02-08", "2027-02-09"]);
  });
  it("a return ticket belongs to both travel days", () => {
    expect(costDays(row({ payment: paidFor("tr-home", "tr-out", "tr-out") }), items)).toEqual(["2027-02-06", "2027-02-20"]);
  });
  it("a typed-in spend linked to a plan item takes the item's days", () => {
    expect(costDays(row({ item_id: "ch-hotel", date: "2027-02-07" }), items)).toHaveLength(3);
  });
  it("anything else keeps its own date", () => {
    expect(costDays(row({ date: "2027-02-12" }), items)).toEqual(["2027-02-12"]);
    expect(costDays(row({ payment: paidFor("ch-undated") }), items)).toEqual(["2027-01-10"]);
    expect(costDays(row({ kind: "payment", item_id: "ch-hotel" }), items)).toEqual(["2027-01-10"]);
  });
});

describe("what two people paid for each other", () => {
  const all = ["Alex", "Blair", "Casey"];
  const row = (paid_by: string, amount: number, split: string[], kind: "expense" | "payment" = "expense"): Expense => ({ id: `${paid_by}${amount}`, kind, paid_by, amount, currency: "AUD", description: "", category: "food", date: "2027-02-12", split, created_by: paid_by, created_at: "" });
  const latest = { rates: { AUD: 4.5, USD: 7, CAD: 5 } };
  // Casey paid 300 for all three, Alex 180 for all three, Blair nothing: 160 each, so Casey +140, Alex +20, Blair −160.
  const rows = [row("Casey", 300, all), row("Alex", 180, all)];

  it("a debt Settle up folds into someone else's payment is still there pair by pair", () => {
    const bal = balances(rows, all, "AUD", latest);
    // Both are owed, so the fewest transfers have Blair pay both and nothing passes between Alex and Casey…
    expect(rounded(settleUp(bal, 0.1))).toEqual([{ from: "Blair", to: "Casey", amount: 140 }, { from: "Blair", to: "Alex", amount: 20 }]);
    // …though between the two of them Alex owes Casey 100 − 60.
    const casey = pairDebts(rows, "Alex", all, "AUD", latest).get("Casey");
    expect(casey).toEqual({ theyPaid: 100, iPaid: 60, paidBack: false, owe: 40 });
  });
  it("pair debts add up to the balance, and a payment back reduces them", () => {
    const paid = [...rows, row("Alex", 50, ["Casey"], "payment")];
    const pairs = pairDebts(paid, "Alex", all, "AUD", latest);
    expect(pairs.get("Casey")).toMatchObject({ owe: -10, paidBack: true, theyPaid: 100, iPaid: 60 });
    const owed = [...pairs.values()].reduce((a, p) => a + p.owe, 0);
    expect(owed).toBeCloseTo(-(balances(paid, all, "AUD", latest).get("Alex") ?? 0));
  });
});

/**
 * Q.3 (N4): a currency added to the trip after some money was locked. The newest rates know it; the older locks do not. Each
 * row is then unavailable in it (never NaN, never 0), and the money figures are worked out in the trip's own currency, which
 * every lock carries, so Settle up never reads an incomplete set as "all square". Locks are read, never rewritten.
 */
describe("a display currency the older locks do not carry (Q.3, N4)", () => {
  const local = "EUR"; // the fixture trip's own currency
  const added = "GBP"; // added to the trip after the spend was locked
  const latest = { rates: { AUD: 0.6, USD: 0.9, GBP: 1.15 } };
  const lockNow = { date: "2026-11-24", rate_date: "2026-11-24", rates: { AUD: 0.6, USD: 0.9 }, source: "ecb", card: null } as FxLock;
  const lockOld = { date: "2026-11-24", rate_date: "2026-11-24", aud: 0.6, usd: 0.9, source: "ecb" } as unknown as FxLock;
  const spend = (fx: FxLock | null, more: Partial<Expense> = {}): Expense => ({ id: "ex-1", kind: "expense", paid_by: "A", split: ["A", "B"], amount: 100, currency: "AUD", description: "x", category: "food", date: "2026-11-24", created_by: "A", created_at: "", amount_local: 60, fx, ...more });

  for (const [shape, fx] of [
    ["current-shape", lockNow],
    ["legacy lower-case", lockOld],
  ] as const) {
    describe(`${shape} lock`, () => {
      it("the row is unavailable in the new currency: no NaN, no zero", () => {
        const v = rowValue(spend(fx), added, latest);
        expect(v.value).toBeNull();
      });
      it("balances and totals in the new currency are unavailable, never NaN", () => {
        expect(balancesOrNull([spend(fx)], ["A", "B"], added, latest)).toBeNull();
        expect(totalInOrNull([spend(fx)], added, latest)).toBeNull();
        expect(paidAndShareOrNull([spend(fx)], ["A", "B"], added, latest)).toBeNull();
        expect(pairDebtsOrNull([spend(fx)], "A", ["A", "B"], added, latest)).toBeNull();
      });
      it("Settle up is worked out in the trip's own currency, exactly, and is not all square", () => {
        const f = settleFigures([spend(fx)], ["A", "B"], added, latest);
        expect(f.cur).toBe(local);
        expect(f.asked).toBe(added);
        expect(f.bal && [...f.bal]).toEqual([
          ["A", 30],
          ["B", -30],
        ]);
        expect(f.transfers).toEqual([{ from: "B", to: "A", amount: 30 }]);
      });
      it("the original amount and the card amount keep their meaning, and the lock is not rewritten", () => {
        const e = spend(fx, { charged_amount: 61.5, charged_currency: "USD" });
        const before = structuredClone(e);
        expect(rowValue(e, "AUD", latest)).toEqual({ value: 100, exact: true, estimate: false });
        expect(rowValue(e, "USD", latest)).toEqual({ value: 61.5, exact: true, estimate: false });
        expect(rowValue(e, local, latest)).toEqual({ value: 60, exact: false, estimate: false });
        settleFigures([e], ["A", "B"], added, latest);
        expect(e).toEqual(before);
      });
    });
  }

  it("a spend paid in the new currency still shows exactly what was paid, and the figures follow the viewer once every row has a rate", () => {
    const paidInIt = spend({ ...lockNow, rates: { ...lockNow.rates, GBP: 1.15 } }, { id: "ex-2", currency: added, amount: 20, amount_local: 23 });
    expect(rowValue(paidInIt, added, latest)).toEqual({ value: 20, exact: true, estimate: false });
    expect(settleFigures([paidInIt], ["A", "B"], added, latest).cur).toBe(added);
    // One older row is enough to move the figures to the trip's own currency.
    expect(settleFigures([paidInIt, spend(lockNow)], ["A", "B"], added, latest).cur).toBe(local);
  });

  it("the square threshold has no rate for a currency the newest rates lack: unavailable, not NaN", () => {
    expect(squareInOrNull(added, { rates: { AUD: 0.6 } })).toBeNull();
    expect(squareInOrNull(local, { rates: {} })).toBe(0.1);
  });

  it("a spend with no lock and no rate, even for the trip's own currency, makes Settle up unavailable, not all square", () => {
    const unsent = spend(null, { id: "ex-3", amount_local: null, currency: "CAD" });
    const f = settleFigures([unsent], ["A", "B"], added, { rates: {} });
    expect(f.cur).toBe(local);
    expect(f.bal).toBeNull();
    expect(f.transfers).toBeNull();
  });
});
