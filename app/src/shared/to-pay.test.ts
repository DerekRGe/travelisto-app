import { describe, expect, it } from "vitest";
import type { BookingReport } from "./api";
import { isPayLater, stillToPay } from "./to-pay";

let n = 0;
const rep = (over: Partial<BookingReport>): BookingReport => ({ id: `bk-${++n}`, target_id: "h-1", user: "Alex", provider: "Booking.com", confirmation_ref: "R1", created_at: `2026-11-0${n % 9 || 1}T00:00:00Z`, ...over });
const later = (over: Partial<BookingReport> = {}) => rep({ cost: 0, cost_local: 0, currency: "NZD", is_deposit: true, total_cost: 790, ...over });

describe("isPayLater", () => {
  it("is a deposit of nothing with a known full price", () => {
    expect(isPayLater(later())).toBe(true);
    expect(isPayLater(rep({ cost: 0, currency: "NZD" }))).toBe(false); // NZ$0 on points: free, nothing to pay
    expect(isPayLater(later({ cost: 100 }))).toBe(false); // a deposit with a balance
    expect(isPayLater(later({ total_cost: null }))).toBe(false);
  });
});

describe("stillToPay", () => {
  it("carries the payer's account id: paid_by_id when someone else pays, else the reporter's user_id (Q.9)", () => {
    expect(stillToPay([later({ user: "Sam", user_id: "acct-A" })])[0].payer_id).toBe("acct-A");
    expect(stillToPay([later({ user: "Sam", user_id: "acct-A", paid_by: "Sam", paid_by_id: "acct-B" })])[0].payer_id).toBe("acct-B");
    // an explicit payer with no id is a legacy row: never the reporter's id
    expect(stillToPay([later({ user: "Sam", user_id: "acct-A", paid_by: "Blair" })])[0].payer_id).toBeUndefined();
    expect(stillToPay([later({ user: "Sam" })])[0].payer_id).toBeUndefined();
  });

  it("lists the expected total, and who is expected to pay", () => {
    expect(stillToPay([later({ paid_by: "Blair" })])).toMatchObject([{ amount: 790, currency: "NZD", paid: 0, payLater: true, payer: "Blair" }]);
  });
  it("a deposit leaves its balance, counted once however many reports repeat it", () => {
    const dep = later({ cost: 200, paid_on: "2026-11-01" });
    expect(stillToPay([dep, { ...dep, id: "bk-copy", user: "Alex" }])).toMatchObject([{ amount: 590, paid: 200, payLater: false }]);
  });
  it("a payment on the same ticket settles it, even when the amount differs from what was expected", () => {
    expect(stillToPay([later({ cost: 200 }), rep({ cost: 560, currency: "NZD" })])).toEqual([]);
  });
  it("cancelled, replaced and placeholder reports owe nothing", () => {
    expect(stillToPay([later({ status: "cancelled" }), later({ confirmation_ref: "R2", status: "superseded" }), later({ provider: null, confirmation_ref: null })])).toEqual([]);
  });
  it("one per ticket: two rooms are two amounts", () => {
    expect(stillToPay([later({ confirmation_ref: "A", total_cost: 266.3 }), later({ confirmation_ref: "B", total_cost: 266.3 })]).map((d) => d.amount)).toEqual([266.3, 266.3]);
  });
  it("carries its own due day when it has one", () => {
    expect(stillToPay([later({ due_on: "2027-02-07" })])[0].due_on).toBe("2027-02-07");
    expect(stillToPay([later()])[0].due_on).toBeUndefined();
  });
});
