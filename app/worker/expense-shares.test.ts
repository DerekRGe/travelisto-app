/** Unequal splits: validation and storage of `shares` (migration 0037). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
beforeAll(async () => { h = await createHarness(); }, 60_000);
afterAll(async () => { await h?.dispose(); });
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ amount: 1, base: "EUR", date: "2026-09-29", rates: { AUD: 0.2, USD: 0.14, CAD: 0.2 } }));
});

const body = (extra: Record<string, unknown> = {}) => ({
  kind: "expense", paid_by: "Alex", amount: 90, currency: "EUR", description: "Dinner", category: "food", date: "2026-11-08",
  split: ["Alex", "Blair"], ...extra,
});
const put = (b: unknown, id = "ex-shares01") => h.call("PUT", `/api/expenses/${id}`, b);

describe("expense rows carry account ids beside the names (roadmap 3.16)", () => {
  it("returns paid_by_id, split_ids and shares_by_id, so two members with one name stay two", async () => {
    const A = h.id("Alex"), B = h.id("Blair");
    const r = await put(body({ shares: { Alex: 60, Blair: 30 } }), "ex-idsrow01");
    expect(r.json.paid_by_id).toBe(A);
    expect(r.json.split_ids).toEqual([A, B]);
    expect(r.json.shares_by_id).toEqual({ [A]: 60, [B]: 30 });
    const state = await h.call("GET", "/api/state");
    expect(state.json.expenses[0]).toMatchObject({ split_ids: [A, B], paid_by_id: A, shares_by_id: { [A]: 60, [B]: 30 } });
  });
  it("an equal split has split_ids and null shares_by_id", async () => {
    const r = await put(body(), "ex-idsrow02");
    expect(r.json.split_ids).toHaveLength(2);
    expect(r.json.shares_by_id).toBeNull();
  });
});

describe("expense shares", () => {
  it("stores shares next to split and returns them", async () => {
    const r = await put(body({ shares: { Alex: 60, Blair: 30 } }));
    expect(r.status).toBe(200);
    expect(r.json.shares).toEqual({ Alex: 60, Blair: 30 });
    expect(r.json.split).toEqual(["Alex", "Blair"]);
  });
  it("equal split has null shares", async () => {
    expect((await put(body())).json.shares).toBeNull();
  });
  it("refuses shares that don't add up, name someone outside the split, or aren't positive", async () => {
    expect((await put(body({ shares: { Alex: 60, Blair: 20 } }))).status).toBe(400);
    expect((await put(body({ shares: { Alex: 90 } }))).status).toBe(400);
    expect((await put(body({ shares: { Alex: 90, Blair: 0 } }))).status).toBe(400);
  });
  it("accepts a cent of rounding", async () => {
    expect((await put(body({ amount: 100, split: ["Alex", "Blair", "Casey"], shares: { Alex: 33.33, Blair: 33.33, Casey: 33.33 } }))).status).toBe(200);
  });
  it("an older client that leaves shares out keeps them while the same people are in it", async () => {
    await put(body({ shares: { Alex: 60, Blair: 30 } }), "ex-sharesa1");
    const same = await put(body({ description: "Dinner 2" }), "ex-sharesa1");
    expect(same.json.shares).toEqual({ Alex: 60, Blair: 30 });
    await put(body({ shares: { Alex: 60, Blair: 30 } }), "ex-sharesb1");
    const changed = await put(body({ split: ["Alex"] }), "ex-sharesb1");
    expect(changed.json.shares).toBeNull();
  });
  it("null shares goes back to an equal split", async () => {
    await put(body({ shares: { Alex: 60, Blair: 30 } }), "ex-sharesc1");
    expect((await put(body({ shares: null }), "ex-sharesc1")).json.shares).toBeNull();
  });
  it("a payment has no shares", async () => {
    expect((await put(body({ kind: "payment", split: ["Blair"], shares: { Blair: 90 } }))).status).toBe(400);
  });
});

describe("an out-of-date app's settle-up payment (R10c)", () => {
  const pay = (headers: Record<string, string>, id: string) => h.call("PUT", `/api/expenses/${id}`, body({ kind: "payment", paid_by: "Blair", split: ["Alex"], description: "Blair paid Alex back", category: "other" }), { headers });
  it("is refused with 426 while any spend has uneven shares, unless the app says it understands shares", async () => {
    expect((await pay({}, "ex-payold01")).status).toBe(200); // nothing uneven yet: equal-split balances are right
    await put(body({ shares: { Alex: 60, Blair: 30 } }), "ex-uneven01");
    const old = await pay({}, "ex-payold02");
    expect(old.status).toBe(426);
    expect(old.json.code).toBe("app_outdated");
    expect((await pay({ "x-app-caps": "shares" }, "ex-paynew01")).status).toBe(200);
    // A plain spend from the old app is still fine: it carries no balance.
    expect((await put(body({ description: "Taxi" }), "ex-plain001")).status).toBe(200);
  });
});
