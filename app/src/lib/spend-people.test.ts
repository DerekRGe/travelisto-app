/** Spend compares people by account id (roadmap 3.16): two people with one display name stay two in every total. */
import { describe, expect, it } from "vitest";
import type { BookingReport, Expense } from "@/shared/api";
import { balances, bookingPayments, owing, pairDebts, paidAndShare, paymentsByPerson, settleUp } from "./spend";
import { labeller, resolveToken, tokenRow, tokenRows } from "./spend-people";

const roster = [
  { id: "u-s1", name: "Sam" },
  { id: "u-s2", name: "Sam" },
  { id: "u-a", name: "Alex" },
];
const rates = { rates: { AUD: 1, USD: 1, CAD: 1 } };
const base = { kind: "expense", description: "x", category: "food", date: "2027-02-06", created_by: "Sam", created_at: "", currency: "EUR" } as const;
const row = (o: Partial<Expense>): Expense => ({ ...base, id: "ex-1", paid_by: "Sam", amount: 90, split: ["Sam", "Sam", "Alex"], ...o });

describe("resolveToken", () => {
  it("keeps an account id, resolves a unique name, and leaves an ambiguous or unknown name as the name", () => {
    expect(resolveToken("u-s2", roster)).toBe("u-s2");
    expect(resolveToken("Alex", roster)).toBe("u-a");
    expect(resolveToken("Sam", roster)).toBe("Sam"); // two Sams: never guessed
    expect(resolveToken("Zed", roster)).toBe("Zed");
    expect(resolveToken(" sam ", roster)).toBe(" sam "); // case and spacing do not make a different name (the server's rule)
    expect(resolveToken("ALEX", roster)).toBe("u-a");
  });
});

describe("two members called Sam", () => {
  const sam1Paid = row({ id: "ex-1", paid_by: "Sam", paid_by_id: "u-s1", split: ["Sam", "Sam", "Alex"], split_ids: ["u-s1", "u-s2", "u-a"], amount: 90 });
  const sam2Paid = row({ id: "ex-2", paid_by: "Sam", paid_by_id: "u-s2", split: ["Sam", "Alex"], split_ids: ["u-s2", "u-a"], amount: 40 });
  const rows = tokenRows([sam1Paid, sam2Paid], roster);
  const tokens = roster.map((p) => p.id);

  it("keeps each Sam's balance apart", () => {
    const bal = balances(owing(rows), tokens, "EUR", rates)!;
    expect(bal.get("u-s1")).toBeCloseTo(60);
    expect(bal.get("u-s2")).toBeCloseTo(20 - 30 + 0); // paid 40, owes 30 and 20
    expect(bal.get("u-a")).toBeCloseTo(-50);
    expect([...bal.values()].reduce((a, v) => a + v, 0)).toBeCloseTo(0);
  });
  it("settle-up names the right Sam", () => {
    const tf = settleUp(balances(owing(rows), tokens, "EUR", rates)!);
    expect(tf.map((x) => [x.from, x.to])).toContainEqual(["u-a", "u-s1"]);
    expect(tf.every((x) => x.from !== x.to)).toBe(true);
  });
  it("paid and share, and pair debts, are per person", () => {
    const per = paidAndShare(rows, tokens, "EUR", rates)!;
    expect(per.get("u-s1")).toMatchObject({ paid: 90, share: 30 });
    expect(per.get("u-s2")).toMatchObject({ paid: 40, share: 50 });
    const pair = pairDebts(rows, "u-s1", tokens, "EUR", rates)!;
    expect(pair.has("u-s2")).toBe(true);
    expect(pair.get("u-s2")?.owe).toBeCloseTo(-30);
  });
  it("shares keyed by id stay apart, and by name resolve through the roster", () => {
    const e = tokenRow(row({ paid_by_id: "u-s1", split_ids: ["u-s1", "u-a"], split: ["Sam", "Alex"], shares: { Sam: 60, Alex: 30 }, shares_by_id: { "u-s1": 60, "u-a": 30 } }), roster);
    expect(e.shares).toEqual({ "u-s1": 60, "u-a": 30 });
    const old = tokenRow(row({ paid_by: "Alex", split: ["Alex", "Sam"], shares: { Alex: 30, Sam: 60 } }), roster);
    expect(old.paid_by).toBe("u-a");
    expect(old.shares).toEqual({ "u-a": 30, Sam: 60 }); // an ambiguous name stays an unresolved name
  });
  it("an older row naming Sam is its own unresolved entry, never merged into either Sam", () => {
    const old = tokenRows([row({ paid_by: "Sam", split: ["Sam", "Alex"], amount: 20 })], roster);
    const bal = balances(owing(old), tokens, "EUR", rates)!;
    expect(bal.get("Sam")).toBeCloseTo(10);
    expect(bal.get("u-s1")).toBe(0);
    expect(bal.get("u-s2")).toBe(0);
  });
  it("two members whose names differ only by case or a trailing space are the same name: tokens apart, labels numbered", () => {
    const r = [{ id: "u-1", name: "Sam" }, { id: "u-2", name: "sam " }];
    expect(labeller(r)("u-1")).toBe("Sam (1)");
    expect(labeller(r)("u-2")).toBe("sam (2)");
    expect(resolveToken("Sam", r)).toBe("Sam");
  });
  it("labels tell the two apart; a lone name is shown as it is", () => {
    const label = labeller(roster);
    expect(label("u-s1")).not.toBe(label("u-s2"));
    expect(label("u-s1")).toContain("Sam");
    expect(label("u-a")).toBe("Alex");
    expect(label("Sam")).toBe("Sam");
  });
});

describe("booking payments are grouped by person, not by display name", () => {
  const twins = [{ id: "u-1", name: "Sam" }, { id: "u-2", name: "sam " }, { id: "u-a", name: "Alex" }];
  const report = (o: Partial<BookingReport>): BookingReport => ({ id: "bk-1", target_id: "ht-x", user: "Sam", user_id: "u-1", provider: "Site", confirmation_ref: "R1", cost: 100, currency: "EUR", cost_local: 100, paid_on: "2026-12-25", created_at: "2026-12-25T00:00:00Z", ...o });

  it("two people with one name who each paid the same amount for one ticket are two payments, each with its own payer", () => {
    const payments = paymentsByPerson([report({ id: "bk-1" }), report({ id: "bk-2", user: "sam ", user_id: "u-2", created_at: "2026-12-25T00:00:01Z" })], undefined, () => undefined, twins);
    expect(payments).toHaveLength(2);
    expect(payments.map((p) => p.payer).sort()).toEqual(["u-1", "u-2"]);
  });
  it("a report from before ids resolves through the roster, and an ambiguous name stays a name that merges with nobody", () => {
    const [byName] = paymentsByPerson([report({ user: "Alex", user_id: undefined })], undefined, () => undefined, twins);
    expect(byName.payer).toBe("u-a");
    const [ambiguous] = paymentsByPerson([report({ user: "Sam", user_id: undefined })], undefined, () => undefined, twins);
    expect(ambiguous.payer).toBe("Sam");
  });
  it("a payment one Sam made covers the other Sam by id, not both Sams by name", () => {
    const rows = bookingPayments([report({ traveler_ids: ["u-2", "u-a"], travelers: "sam , Alex" })], new Map(), twins);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paid_by_id: "u-1", split_ids: ["u-2", "u-a"] });
    const [row] = tokenRows(rows, twins);
    expect(row.paid_by).toBe("u-1");
    expect(row.split).toEqual(["u-2", "u-a"]);
  });
});
