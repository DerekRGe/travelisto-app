/** One person under two spellings in an expense (audit A11): identities become account ids first, repeats are refused, then shares are checked. */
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
  kind: "expense", paid_by: "Alex", amount: 100, currency: "EUR", description: "Dinner", category: "food", date: "2026-11-08",
  split: ["Alex", "Blair"], ...extra,
});
let n = 0;
const put = (b: unknown, headers?: Record<string, string>) => h.call("PUT", `/api/expenses/ex-alias${String(++n).padStart(3, "0")}`, b, headers ? { headers } : undefined);

describe("an expense that names one person two ways", () => {
  it("refuses the audit's case (a name and an id for Alex in split and shares) instead of storing 30/40", async () => {
    const r = await put(body({ amount: 100, split: ["Alex", h.id("Alex"), "Blair"], shares: { Alex: 30, [h.id("Alex")]: 30, Blair: 40 } }));
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.json)).toMatch(/same person twice/);
  });
  it("refuses a name and an id in split, even with no shares", async () => {
    expect((await put(body({ split: ["Alex", h.id("Alex")] }))).status).toBe(400);
  });
  it("refuses spellings that differ only in case or spaces", async () => {
    expect((await put(body({ split: ["Alex", " alex ", "Blair"] }))).status).toBe(400);
    expect((await put(body({ split: ["Alex", "Blair"], shares: { Alex: 30, " ALEX": 30, Blair: 40 } }))).status).toBe(400);
  });
  it("refuses the same name repeated in split", async () => {
    expect((await put(body({ split: ["Blair", "Blair"] }))).status).toBe(400);
  });
});

describe("one person under one spelling, whichever it is", () => {
  const stored = (r: { json: any }) => [r.json.split, r.json.shares];
  it("keeps the intended 60/40 by names, by ids, by mixed keys, and by case and spaces", async () => {
    const A = h.id("Alex"), B = h.id("Blair");
    const shapes: Record<string, unknown>[] = [
      { split: ["Alex", "Blair"], shares: { Alex: 60, Blair: 40 } },
      { paid_by: A, split: [A, B], shares: { [A]: 60, [B]: 40 } },
      { split: [A, "Blair"], shares: { Alex: 60, [B]: 40 } }, // split by id, shares by name
      { split: ["Alex", "Blair"], shares: { [A]: 60, [B]: 40 } }, // split by name, shares by id
      { split: [" alex", "BLAIR "], shares: { " ALEX ": 60, blair: 40 } },
    ];
    for (const s of shapes) {
      const r = await put(body(s));
      expect(r.status, JSON.stringify(s)).toBe(200);
      expect(stored(r)).toEqual([["Alex", "Blair"], { Alex: 60, Blair: 40 }]);
    }
  });
  it("still checks the shares against the split once names are ids", async () => {
    const A = h.id("Alex");
    expect((await put(body({ split: [A, "Blair"], shares: { Alex: 60, Blair: 30 } }))).status).toBe(400); // does not add up
    expect((await put(body({ split: [A, "Blair"], shares: { Alex: 100 } }))).status).toBe(400); // leaves Blair out
    expect((await put(body({ split: ["Alex"], shares: { Alex: 60, Blair: 40 } }))).status).toBe(400); // names someone outside
  });
  it("an equal split by id or by name is the same row", async () => {
    expect(stored(await put(body({ split: [h.id("Alex"), h.id("Blair")] })))).toEqual([["Alex", "Blair"], null]);
    expect(stored(await put(body()))).toEqual([["Alex", "Blair"], null]);
  });
  it("refuses someone who is not a traveler, as before", async () => {
    expect((await put(body({ split: ["Alex", "Mum"] }))).status).toBe(400);
    expect((await put(body({ split: ["Alex", "Nobody"] }))).status).toBe(400);
  });
});

describe("replay across spellings", () => {
  const rev = { "x-expense-revision": "rev-alias-1" };
  it("a retry of the same body, and of the same people spelled as ids, is a replay", async () => {
    const id = "ex-aliasrep1";
    const first = await h.call("PUT", `/api/expenses/${id}`, body({ shares: { Alex: 60, Blair: 40 } }), { headers: rev });
    expect(first.status).toBe(200);
    const same = await h.call("PUT", `/api/expenses/${id}`, body({ shares: { Alex: 60, Blair: 40 } }), { headers: rev });
    expect(same.status).toBe(200);
    expect(same.json.version).toBe(first.json.version);
    const A = h.id("Alex"), B = h.id("Blair");
    const ids = await h.call("PUT", `/api/expenses/${id}`, body({ paid_by: A, split: [A, B], shares: { [A]: 60, [B]: 40 } }), { headers: rev });
    expect(ids.status).toBe(200);
    expect(ids.json.version).toBe(first.json.version);
  });
  it("the same revision with different people is still refused", async () => {
    const id = "ex-aliasrep2";
    await h.call("PUT", `/api/expenses/${id}`, body(), { headers: rev });
    expect((await h.call("PUT", `/api/expenses/${id}`, body({ split: ["Alex"] }), { headers: rev })).status).toBe(409);
  });
});
