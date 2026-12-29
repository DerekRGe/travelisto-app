import { describe, expect, it } from "vitest";
import type { Expense } from "@/shared/api";
import { balances, paidAndShare, pairDebts, rowValue, settleUp } from "./spend";

const base = { kind: "expense", description: "x", category: "food", date: "2027-02-06", created_by: "Alex", created_at: "" } as const;
const rates = { rates: { AUD: 5, USD: 7, CAD: 5 } };
const trav = ["Alex", "Blair", "Casey"];
const equal: Expense = { ...base, id: "ex-1", paid_by: "Alex", amount: 90, currency: "EUR", split: trav, amount_local: 90 };
const uneven: Expense = { ...base, id: "ex-2", paid_by: "Blair", amount: 100, currency: "AUD", split: ["Alex", "Blair"], shares: { Alex: 75, Blair: 25 }, amount_local: 500, fx: { rates: { AUD: 5, USD: 7, CAD: 5 }, date: "2027-02-06", rate_date: "2027-02-06", source: "ecb" } as never };

describe("settle up with equal and unequal spends", () => {
  it("equal stays the default when shares is missing; mixed rows sum to zero", () => {
    const bal = balances([equal, uneven], trav, "EUR", rates)!;
    // equal: Alex +90, each -30. uneven: Blair +500, Alex -375, Blair -125.
    expect(bal.get("Alex")).toBeCloseTo(90 - 30 - 375);
    expect(bal.get("Blair")).toBeCloseTo(-30 + 500 - 125);
    expect(bal.get("Casey")).toBeCloseTo(-30);
    expect([...bal.values()].reduce((a, v) => a + v, 0)).toBeCloseTo(0);
    expect(settleUp(bal).reduce((a, tf) => a + tf.amount, 0)).toBeGreaterThan(0);
  });
  it("each entry keeps its own date's rate: shares apply to the entry's value in the display currency", () => {
    expect(rowValue(uneven, "AUD", rates).value).toBe(100);
    const bal = balances([uneven], ["Alex", "Blair"], "AUD", rates)!;
    expect(bal.get("Alex")).toBeCloseTo(-75);
    expect(bal.get("Blair")).toBeCloseTo(75);
  });
  it("breakdowns follow the shares", () => {
    const ps = paidAndShare([uneven], ["Alex", "Blair"], "AUD", rates)!;
    expect(ps.get("Alex")?.share).toBeCloseTo(75);
    expect(ps.get("Blair")).toMatchObject({ paid: 100 });
    expect(pairDebts([uneven], "Alex", trav, "AUD", rates)!.get("Blair")?.owe).toBeCloseTo(75);
  });
  it("a one-cent rounding in the shares still balances to zero", () => {
    const e: Expense = { ...equal, amount: 100, amount_local: 100, shares: { Alex: 33.33, Blair: 33.33, Casey: 33.33 } };
    expect([...balances([e], trav, "EUR", rates)!.values()].reduce((a, v) => a + v, 0)).toBeCloseTo(0);
  });
});
