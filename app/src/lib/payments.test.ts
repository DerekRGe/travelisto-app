import { describe, expect, it } from "vitest";
import type { BookingRefund, BookingReport } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { bookedCosts, computeBudget } from "@/components/budget/model";
import type { IndexedItem } from "@/lib/items";
import { balances, bookingPayments, owing, refundablePayments, settleUp } from "@/lib/spend";
import { canonicalPayments, mayCorrectPaymentMoney } from "@/shared/payments";

const everyone = ["Alex", "Blair", "Casey"];
const bookingSpends = (...args: Parameters<typeof bookingPayments>) => owing(bookingPayments(...args));
const closedPayments = (...args: Parameters<typeof refundablePayments>) => refundablePayments(...args).filter((p) => p.status === "closed");
const legs = {
  out: { id: "out", travelers: "all", date: "2027-02-07" },
  back: { id: "back", travelers: "all", date: "2027-02-19" },
  ej: { id: "ej", travelers: "Blair, Casey", date: "2027-02-07" },
};
const content = { trip: { travelers: everyone }, hotels: [{ id: "hotel" }], restaurants: [], experiences: [], transport: Object.values(legs) } as unknown as ContentBundle;
const items = new Map<string, IndexedItem>([
  ["hotel", { id: "hotel", kind: "hotel", name_en: "Hotel", href: "", item: {} }],
  ...Object.values(legs).map((l): [string, IndexedItem] => [l.id, { id: l.id, kind: "transport", name_en: l.id, href: "", item: { ...l, from_city: "a", to_city: "b" } } as unknown as IndexedItem]),
] as [string, IndexedItem][]);
const opts = { everyone, leg: (id: string) => legs[id as keyof typeof legs] };

let n = 0;
const rep = (o: Partial<BookingReport>): BookingReport => {
  n++;
  return { id: `bk-${n}`, target_id: "out", user: "Alex", provider: "Air Portugal", created_at: new Date(Date.UTC(2026, 10, 24, 0, 0, n)).toISOString(), currency: "EUR", ...o };
};
/** Each payment's money once: 900 on the ticket means cost and locked EUR are both 900. */
const paid = (c: number, o: Partial<BookingReport> = {}) => rep({ cost: c, cost_local: c, ...o });
const refund = (booking_id: string, o: Partial<BookingRefund>): BookingRefund => ({ id: `rf-${++n}`, booking_id, status: "received", amount: 0, currency: "EUR", amount_local: 0, user: "Alex", created_at: "", ...o });

const rates = { rates: { AUD: 1, USD: 1, CAD: 1 } };
const totals = (reports: BookingReport[], refunds: BookingRefund[] = []) => {
  const budgetPaid = [...bookedCosts(content, reports, null, refunds).values()].reduce((a, b) => a + (b.local ?? 0), 0);
  const spendPaid = bookingPayments(reports, items, everyone, refunds).reduce((a, r) => a + (r.amount_local as number), 0);
  const canonical = canonicalPayments(reports, refunds, opts).reduce((a, p) => a + (p.net_local ?? 0), 0);
  const rows = bookingSpends(reports, items, everyone, refunds);
  return { budgetPaid, spendPaid, canonical, rows, bal: balances(rows, everyone, "EUR", rates)! };
};
/** The invariant: Budget paid = Spend payments = canonical payments, in every scenario below. */
const check = (name: string, reports: BookingReport[], expected: number, refunds?: BookingRefund[]) =>
  it(`${name}: Budget, Spend and canonical all say €${expected}`, () => {
    const t = totals(reports, refunds);
    expect(t.canonical).toBeCloseTo(expected, 2);
    expect(t.budgetPaid).toBeCloseTo(expected, 2);
    expect(t.spendPaid).toBeCloseTo(expected, 2);
  });

describe("F03: one payment, one count", () => {
  const ref = { confirmation_ref: "R1" };
  check("a shared ticket reported on outbound and return", [paid(900, { ...ref }), paid(900, { ...ref, target_id: "back" })], 900);
  check("repeated reports of the same payment", [paid(900, { ...ref }), paid(900, { ...ref }), paid(900, { ...ref })], 900);
  check("a report whose cost sits on the other leg", [paid(900, { ...ref }), rep({ ...ref, target_id: "back" })], 900);
  check("different payers on separate tickets", [paid(900, { confirmation_ref: "A", user: "Blair", travelers: "Blair, Alex" }), paid(900, { confirmation_ref: "B", user: "Casey", travelers: "Casey, Alex" })], 1800);
  check("identical amounts on genuinely separate tickets", [paid(900, { confirmation_ref: "A" }), paid(900, { confirmation_ref: "B" })], 1800);
  check("no reference: its own ticket, even at the same amount", [paid(900), paid(900)], 1800);
  check("partial coverage: seats add up", [paid(300, { ...ref, travelers: "Alex" }), paid(300, { ...ref, travelers: "Blair" }), paid(300, { ...ref, travelers: "Casey" })], 900);
  check("a seat re-reported on a whole-group ticket joins it", [paid(900, { ...ref, travelers: "all" }), paid(300, { ...ref, travelers: "Alex" })], 900);
  check("deposit then balance on one ticket", [paid(300, { ...ref, is_deposit: true, total_cost: 900, paid_on: "2026-12-24" }), paid(600, { ...ref, paid_on: "2027-01-12" })], 900);
  check("two equal deposits on different days", [paid(300, { ...ref, is_deposit: true, paid_on: "2026-12-24" }), paid(300, { ...ref, is_deposit: true, paid_on: "2027-01-12" })], 600);
  check("explicit payment ids separate an otherwise identical pair", [paid(300, { ...ref, payment_id: "pay-a" }), paid(300, { ...ref, payment_id: "pay-b" })], 600);
  check("an explicit payment id joins differing reports", [paid(300, { confirmation_ref: "A", payment_id: "pay-x" }), paid(300, { confirmation_ref: "B", payment_id: "pay-x", target_id: "back" })], 300);
  check("named all unequal instalments and dates", [paid(300, { ...ref, travelers: "all", paid_on: "2026-12-24" }), paid(600, { ...ref, travelers: "all", paid_on: "2026-12-25" })], 900);
  check("named all unequal same-day payments", [paid(300, { ...ref, travelers: "all", paid_on: "2026-12-24" }), paid(600, { ...ref, travelers: "all", paid_on: "2026-12-24" })], 900);
  check("equal nondeposit instalments on different days", [paid(300, { ...ref, travelers: "all", paid_on: "2026-12-24" }), paid(300, { ...ref, travelers: "all", paid_on: "2026-12-25" })], 600);
  check("equal same-day payments by different payers", [paid(300, { ...ref, travelers: "all", paid_on: "2026-12-24" }), paid(300, { ...ref, travelers: "all", user: "Blair", paid_on: "2026-12-24" })], 600);
  check("a seat on another payment day is additional money", [paid(900, { ...ref, travelers: "all", paid_on: "2026-12-24" }), paid(300, { ...ref, travelers: "Blair", paid_on: "2026-12-25" })], 1200);
  check("a seat paid by someone else is additional money", [paid(900, { ...ref, travelers: "all" }), paid(300, { ...ref, travelers: "Blair", user: "Blair" })], 1200);
  check("equal deposit and balance on the same day", [paid(300, { ...ref, travelers: "all", is_deposit: true, paid_on: "2026-12-24" }), paid(300, { ...ref, travelers: "all", paid_on: "2026-12-24" })], 600);
  it("explicit existing link retains the legacy multileg group, FX, payer and refunds", () => {
    const a = paid(400, { ...ref, currency: "AUD", cost_local: 1800, paid_on: "2026-12-24" });
    const back = paid(400, { ...ref, currency: "AUD", cost_local: 1900, paid_on: "2026-12-25", target_id: "back" });
    const linked = paid(400, { ...ref, currency: "AUD", cost_local: 2000, user: "Blair", payment_id: `bk:${a.id}`, paid_on: "2026-12-26" });
    const moneyBack = [refund(back.id, { amount: 100, amount_local: 450 })];
    const [p] = canonicalPayments([linked, back, a], moneyBack, opts);
    expect(p).toMatchObject({ payer: "Alex", amount: 400, local: 1800, net_local: 1350, received_local: 450 });
    expect(p.reports).toHaveLength(3);
    expect(totals([a, back, linked], moneyBack).budgetPaid).toBe(1350);
  });
  it("a seat reported before its wider payment never supplies the payment price or FX", () => {
    const seat = paid(100, { ...ref, currency: "AUD", cost_local: 450, travelers: "Blair", paid_on: "2026-12-24" });
    const group = paid(300, { ...ref, currency: "AUD", cost_local: 1500, travelers: "all", paid_on: "2026-12-24" });
    for (const reports of [[seat, group], [group, seat]]) {
      expect(canonicalPayments(reports, [], opts)).toEqual([expect.objectContaining({ amount: 300, local: 1500, payer: "Alex" })]);
      expect(totals(reports).budgetPaid).toBe(1500);
    }
  });
  check("different-currency subset payments never merge", [paid(900, { ...ref, currency: "AUD", travelers: "all" }), paid(300, { ...ref, currency: "EUR", travelers: "Blair" })], 1200);
  check("a subset costing more than a wider report is additional money", [paid(100, { ...ref, travelers: "all" }), paid(300, { ...ref, travelers: "Blair" })], 400);
  it("links referencing different reports of the same legacy payment count once", () => {
    const a = paid(900, { ...ref });
    const b = paid(900, { ...ref, target_id: "back" });
    const c = paid(900, { ...ref, payment_id: `bk:${a.id}` });
    const d = paid(900, { ...ref, payment_id: `bk:${b.id}` });
    expect(canonicalPayments([a, b, c, d], [], opts)).toEqual([expect.objectContaining({ local: 900, reports: expect.arrayContaining([a, b, c, d]) })]);
  });
  it("linking a named subset to an unnamed legacy payment preserves original everyone coverage", () => {
    const original = paid(900, { target_id: "hotel", confirmation_ref: "UNNAMED" });
    const linked = paid(900, { target_id: "hotel", confirmation_ref: "UNNAMED", travelers: "Blair", payment_id: `bk:${original.id}` });
    expect(canonicalPayments([original, linked], [], opts)).toEqual([expect.objectContaining({ local: 900, covered: everyone, unspecified: true })]);
    expect(totals([original, linked]).bal.get("Casey")).toBe(-300);
  });
  it("a self anchor on an edited legacy row retains the existing inferred multileg payment", () => {
    const a = paid(900, { ...ref });
    const b = paid(900, { ...ref, target_id: "back" });
    expect(canonicalPayments([{ ...a, payment_id: `bk:${a.id}` }, b], [], opts)).toHaveLength(1);
  });
  it("a new report linked to a carried legacy chain retains its original FX lock", () => {
    const a = paid(400, { ...ref, currency: "AUD", cost_local: 1800, status: "superseded" });
    const b = paid(400, { ...ref, currency: "AUD", cost_local: 1900, supersedes: a.id });
    const c = paid(400, { ...ref, currency: "AUD", cost_local: 2000, payment_id: `bk:${a.id}` });
    expect(canonicalPayments([a, b, c], [], opts)).toEqual([expect.objectContaining({ local: 1800 })]);
  });
  it("a carried legacy replacement keeps the explicit payment identity for later reports", () => {
    const a = paid(400, { ...ref, currency: "AUD", cost_local: 1800, payment_id: "stable-payment", status: "superseded" });
    const b = paid(400, { ...ref, currency: "AUD", cost_local: 1900, supersedes: a.id });
    const c = paid(400, { ...ref, currency: "AUD", cost_local: 2000, payment_id: "stable-payment" });
    expect(canonicalPayments([a, b, c], [], opts)).toEqual([expect.objectContaining({ id: "pay:stable-payment", local: 1800 })]);
  });
  it("explicitly linked coverage across different leg parties preserves every named traveler", () => {
    const a = paid(900, { ...ref, target_id: "ej", travelers: "Blair, Casey", payment_id: "shared-parties" });
    const b = paid(900, { ...ref, target_id: "out", travelers: "Alex", payment_id: "shared-parties" });
    expect(canonicalPayments([a, b], [], opts)).toEqual([expect.objectContaining({ covered: everyone, local: 900 })]);
    expect(totals([a, b]).bal.get("Blair")).toBe(-300);
  });
  it("identifies the authoritative amount report and whether a Keep-current money edit is safe", () => {
    const a = paid(300, { ...ref, payment_id: "source-payment" });
    const b = paid(300, { ...ref, payment_id: "source-payment" });
    const [p] = canonicalPayments([a, b], [], opts);
    expect(p.source_report_id).toBe(a.id);
    expect(mayCorrectPaymentMoney(p, a.id)).toBe(true);
    expect(mayCorrectPaymentMoney(p, b.id)).toBe(false);
    const legacyA = { ...a, payment_id: null };
    const legacyB = { ...b, payment_id: null };
    const [legacy] = canonicalPayments([legacyA, legacyB], [], opts);
    expect(mayCorrectPaymentMoney(legacy, a.id)).toBe(false);
    expect(mayCorrectPaymentMoney(legacy, b.id)).toBe(false);
  });
  const room = { confirmation_ref: "H1", target_id: "hotel" };
  check("unnamed hotel deposit and balance on one ref", [paid(500, { ...room, is_deposit: true, paid_on: "2026-12-24" }), paid(1500, { ...room })], 2000);
  check("unnamed hotel paid by two people on one ref", [paid(500, { ...room, user: "Alex" }), paid(900, { ...room, user: "Blair" })], 1400);
  check("an unnamed hotel report repeated by the same payer merges", [paid(500, { ...room }), paid(500, { ...room })], 500);
  check("equal unnamed hotel payments by different payers stay separate", [paid(800, { ...room, user: "Alex" }), paid(800, { ...room, user: "Blair" })], 1600);
  check("unnamed hotel reports with no reference stay per report", [paid(800, { target_id: "hotel", user: "Alex" }), paid(800, { target_id: "hotel", user: "Blair" })], 1600);
  check("zero-cost booking", [paid(0, { ...ref })], 0);
  check("a booking covering only the payer still counts as paid", [paid(1354, { confirmation_ref: "Z", target_id: "ej", user: "Blair", travelers: "Blair" })], 1354);

  it("a shared €900 ticket on two legs settles at €300 each, not €600", () => {
    const { rows, bal } = totals([paid(900, { ...ref }), paid(900, { ...ref, target_id: "back" })]);
    expect(rows).toHaveLength(1);
    expect(settleUp(bal)).toEqual([
      { from: "Blair", to: "Alex", amount: 300 },
      { from: "Casey", to: "Alex", amount: 300 },
    ]);
  });

  it("a booking covering only the payer creates no debt", () => {
    const self = paid(1354, { confirmation_ref: "Z", target_id: "ej", user: "Blair", travelers: "Blair" });
    expect(bookingSpends([self], items, everyone)).toEqual([]);
    expect(bookingPayments([self], items, everyone)).toHaveLength(1);
  });

  it("identifies the same payment whichever report arrived first, keeping the first payer", () => {
    const a = paid(900, { ...ref, user: "Casey", created_at: "2026-12-24T00:00:00Z" });
    const b = paid(900, { ...ref, user: "Blair", created_at: "2026-12-25T00:00:00Z", target_id: "back" });
    expect(canonicalPayments([b, a], [], opts)).toEqual([expect.objectContaining({ payer: "Casey", id: `bk:${a.id}`, target_id: "out" })]);
  });

  it("one AUD ticket reported on two legs a day apart locks twice but is one payment, at the earliest lock", () => {
    const aud = (over: Partial<BookingReport>) => rep({ ...ref, cost: 400, currency: "AUD", ...over });
    const a = aud({ cost_local: 1864.12, paid_on: "2026-12-24" });
    const b = aud({ cost_local: 1871.4, paid_on: "2026-12-25", target_id: "back" });
    const payments = canonicalPayments([b, a], [], opts);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ local: 1864.12, amount: 400, currency: "AUD" });
    const t = totals([a, b]);
    expect(t.budgetPaid).toBeCloseTo(1864.12, 2);
    expect(t.spendPaid).toBeCloseTo(1864.12, 2);
    expect(bookingPayments([a, b], items, everyone)[0]).toMatchObject({ amount: 400, amount_local: 1864.12, currency: "AUD" });
  });
});

describe("F08: reservation status is not financial history", () => {
  const closed = (o: Partial<BookingReport> = {}) => paid(900, { confirmation_ref: "C1", status: "cancelled", ...o });
  const a = () => closed();

  const noRefund = a();
  check("cancelled, no refund", [noRefund], 900);
  it("cancelled, no refund: still settles, and says so", () => {
    const { rows, bal } = totals([noRefund]);
    expect(rows[0].payment).toMatchObject({ status: "closed", received_local: 0, pending_local: 0 });
    expect(bal.get("Blair")).toBe(-300);
  });

  const full = a();
  check("full refund", [full], 0, [refund(full.id, { amount: 900, amount_local: 900 })]);
  it("full refund: nobody owes anything", () => expect(totals([full], [refund(full.id, { amount: 900, amount_local: 900 })]).rows).toEqual([]));

  const part = a();
  const partial = [refund(part.id, { amount: 300, amount_local: 300 })];
  check("partial refund", [part], 600, partial);
  it("partial refund: settles the net, in the paid currency", () => {
    const { rows, bal } = totals([part], partial);
    expect(rows[0]).toMatchObject({ amount: 600, amount_local: 600 });
    expect(bal.get("Casey")).toBe(-200);
  });

  const feeOne = a();
  check("a refund after a fee counts only the money back; the fee is not subtracted again", [feeOne], 100, [refund(feeOne.id, { amount: 800, amount_local: 800, fee: 100 })]);

  const pend = a();
  check("a pending refund doesn't reduce paid", [pend], 900, [refund(pend.id, { status: "pending", amount: 900, amount_local: 900 })]);

  const replacedOther = paid(900, { confirmation_ref: "OLD", status: "superseded" });
  check("replaced with a different price: both payments count", [replacedOther, paid(1000, { confirmation_ref: "NEW", supersedes: replacedOther.id })], 1900);

  const samePriceSameRef = paid(900, { confirmation_ref: "OLD2", status: "superseded" });
  check("a reissue at the same price by the same payer on the same ticket is one payment", [samePriceSameRef, paid(900, { confirmation_ref: "OLD2", supersedes: samePriceSameRef.id })], 900);

  const cathay = paid(5000, { provider: "Air Portugal", confirmation_ref: "OLD", status: "superseded" });
  check("the same price on a different ticket is new money: no refund is invented", [cathay, paid(5000, { provider: "Qantas", confirmation_ref: "NEW", supersedes: cathay.id })], 10000);

  const sameRefNewPrice = paid(900, { confirmation_ref: "SAME", status: "superseded" });
  check("same ticket at a new price: nothing is invented, both count", [sameRefNewPrice, paid(1000, { confirmation_ref: "SAME", supersedes: sameRefNewPrice.id })], 1900);

  const otherPayer = paid(900, { confirmation_ref: "P1", status: "superseded", user: "Alex" });
  check("a replacement never moves a payment to another payer", [otherPayer, paid(900, { confirmation_ref: "P1", supersedes: otherPayer.id, user: "Blair" })], 1800);

  const wrongAmount = paid(900, { confirmation_ref: "FIX", status: "superseded", payment_id: "pay-fix" });
  check("a shared payment_id is a correction, at the newest price", [wrongAmount, paid(1000, { confirmation_ref: "FIX", supersedes: wrongAmount.id, payment_id: "pay-fix" })], 1000);

  const noCostReplacement = paid(900, { confirmation_ref: "KEEP", status: "superseded" });
  check("a replacement without a cost doesn't drop what was paid", [noCostReplacement, rep({ confirmation_ref: "KEEP", supersedes: noCostReplacement.id })], 900);

  const chainA = paid(900, { confirmation_ref: "CH", status: "superseded" });
  const chainC = paid(900, { confirmation_ref: "CH", status: "superseded", supersedes: chainA.id });
  const chainD = paid(900, { confirmation_ref: "CH", status: "cancelled", supersedes: chainC.id });
  check("a carried chain A→C→D is one payment, and a refund on its first row applies", [chainA, chainC, chainD], 600, [refund(chainA.id, { amount: 300, amount_local: 300 })]);
  it("a carried chain has one row and offers one refund action", () => {
    const rows = closedPayments([chainA, chainC, chainD], items, everyone);
    expect(rows).toHaveLength(1);
    expect(rows[0].reports.map((r) => r.id).sort()).toEqual([chainA.id, chainC.id, chainD.id].sort());
  });

  it("a replacement on a different item counts where the active booking now is", () => {
    const old = paid(900, { confirmation_ref: "M1", status: "superseded", target_id: "out" });
    const moved = paid(900, { confirmation_ref: "M1", supersedes: old.id, target_id: "back" });
    expect([...bookedCosts(content, [old, moved]).entries()].filter(([, b]) => (b.local ?? 0) > 0).map(([k]) => k)).toEqual(["back"]);
  });

  it("a cancelled subset refund keeps coverage active and splits net among original travelers", () => {
    const group = paid(900, { confirmation_ref: "PART", travelers: "all", paid_on: "2026-12-24" });
    const seat = paid(300, { confirmation_ref: "PART", travelers: "Blair", paid_on: "2026-12-24", status: "cancelled" });
    const moneyBack = [refund(seat.id, { amount: 300, amount_local: 300 })];
    const t = totals([group, seat], moneyBack);
    expect(t).toMatchObject({ budgetPaid: 600, spendPaid: 600, canonical: 600 });
    expect(t.rows[0].split).toEqual(everyone);
    expect(t.bal.get("Blair")).toBe(-200);
    expect(t.bal.get("Casey")).toBe(-200);
    expect(refundablePayments([group, seat], items, everyone, moneyBack)).toHaveLength(1);
    expect(closedPayments([group, seat], items, everyone, moneyBack)).toHaveLength(0);
  });

  it("a cancelled report of a payment another active report still holds keeps it active", () => {
    const [p] = canonicalPayments([closed(), paid(900, { confirmation_ref: "C1" })], [], opts);
    expect(p).toMatchObject({ status: "active", local: 900 });
  });

  it("adds to the line's cost but covers nobody, on an item with no other booking", () => {
    const c = closed({ target_id: "hotel", travelers: "all" });
    const b = computeBudget({ rows: [{ category: "lodging", item: "Hotel", est_local: "3000", item_id: "hotel" }], summaryHtml: "" } as unknown as ContentBundle["budget"], undefined, null, bookedCosts(content, [c]));
    expect(b.lines[0]).toMatchObject({ paid: 900, rest: 3000, cost: 3900, booked: false });
  });
});

describe("paid_by: who booked it is not always who paid", () => {
  const ref = { confirmation_ref: "PB1" };

  it("the payer defaults to whoever reported it", () => {
    const a = paid(900, { ...ref });
    expect(canonicalPayments([a], [], opts)[0].payer).toBe("Alex");
    expect(bookingPayments([a], items, everyone)[0]).toMatchObject({ paid_by: "Alex", created_by: "Alex" });
  });

  it("paid_by moves the credit in Settle up from the reporter to the payer", () => {
    const a = paid(900, { ...ref, paid_by: "Blair" });
    const { bal } = totals([a]);
    expect(canonicalPayments([a], [], opts)[0].payer).toBe("Blair");
    expect(bal.get("Blair")).toBeCloseTo(600, 2);
    expect(bal.get("Alex")).toBeCloseTo(-300, 2);
    expect(settleUp(bal)).toEqual([
      { from: "Alex", to: "Blair", amount: 300 },
      { from: "Casey", to: "Blair", amount: 300 },
    ]);
  });

  it("two reports of one ticket that agree on the payer count once, whoever reported them", () => {
    const alexForBlair = paid(900, { ...ref, paid_by: "Blair" });
    const blair = paid(900, { ...ref, user: "Blair", target_id: "back" });
    const payments = canonicalPayments([alexForBlair, blair], [], opts);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ payer: "Blair", local: 900 });
  });

  check("inferred reports of one ticket naming different payers are different money", [paid(900, { ...ref, paid_by: "Blair" }), paid(900, { ...ref })], 1800);

  it("an explicit payment whose reports disagree has one payer: the earliest report's", () => {
    const a = paid(900, { ...ref, payment_id: "pay-1", paid_by: "Blair" });
    const b = paid(900, { ...ref, payment_id: "pay-1", user: "Casey", target_id: "back" });
    const payments = canonicalPayments([b, a], [], opts);
    expect(payments).toHaveLength(1);
    expect(payments[0].payer).toBe("Blair");
  });

  it("a deposit and its balance on someone else's card both credit that payer", () => {
    const room = { confirmation_ref: "PBH", target_id: "hotel", travelers: "all" };
    const deposit = paid(300, { ...room, is_deposit: true, total_cost: 900, paid_on: "2026-12-24", paid_by: "Blair" });
    const balance = paid(600, { ...room, paid_on: "2027-01-12", user: "Blair" });
    const payments = canonicalPayments([deposit, balance], [], opts);
    expect(payments.map((p) => p.payer)).toEqual(["Blair", "Blair"]);
    expect(totals([deposit, balance]).bal.get("Blair")).toBeCloseTo(600, 2);
  });

  it("a replacement keeping the payer carries the payment; one naming another payer is separate money", () => {
    const old = paid(900, { confirmation_ref: "PBR", status: "superseded", paid_by: "Blair" });
    const kept = paid(900, { confirmation_ref: "PBR", supersedes: old.id, paid_by: "Blair" });
    expect(canonicalPayments([old, kept], [], opts)).toEqual([expect.objectContaining({ payer: "Blair", local: 900 })]);
    const other = paid(900, { confirmation_ref: "PBR", supersedes: old.id });
    expect(canonicalPayments([old, other], [], opts).map((p) => p.payer).sort()).toEqual(["Alex", "Blair"]);
  });
});
