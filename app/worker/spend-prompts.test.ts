/** Hidden "Did you pay for …?" prompts on Spend, and spends linked to a plan item (migration 0028). */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const MUM = { as: "mum@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ amount: 1, base: "EUR", date: "2026-11-06", rates: { AUD: 0.22, USD: 0.15, CAD: 0.21 } }));
});

const mine = async (who: { as: string }) => (await h.call("GET", "/api/state", undefined, who)).json.spend_dismissals as { item_id: string; user: string; reason: string }[];

describe("spend prompt dismissals", () => {
  it("hides a prompt for me only, replaces the reason, and brings it back", async () => {
    const put = await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "covered" }, BLAIR);
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ item_id: "x-1", user: "Blair", reason: "covered" });
    await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "skip" }, BLAIR);
    expect(await mine(BLAIR)).toEqual([expect.objectContaining({ item_id: "x-1", user: "Blair", reason: "skip" })]);
    // Casey's state doesn't carry Blair's rows, and his own are separate.
    expect(await mine(CASEY)).toEqual([]);
    await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "covered" }, CASEY);
    expect(await mine(BLAIR)).toHaveLength(1);
    // Bringing it back deletes only mine.
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: null }, BLAIR)).json).toEqual({ ok: true });
    expect(await mine(BLAIR)).toEqual([]);
    expect(await mine(CASEY)).toHaveLength(1);
  });

  it("rejects unknown items and bad reasons", async () => {
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "no-such-item", reason: "skip" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "later" }, BLAIR)).status).toBe(400);
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "skip", user: "Casey" }, BLAIR)).status).toBe(400);
  });

  it("keeps family members out (403), reading and writing", async () => {
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: "skip" }, MUM)).status).toBe(403);
    expect((await h.call("PUT", "/api/spend/prompts", { item_id: "x-1", reason: null }, MUM)).status).toBe(403);
    expect((await h.call("GET", "/api/state", undefined, MUM)).status).toBe(403);
  });
});

describe("a spend linked to a plan item", () => {
  const body = { kind: "expense", paid_by: "Blair", amount: 1574, currency: "EUR", description: "Disney ticket", category: "tickets", date: "2026-11-07", split: ["Blair"] };

  it("saves item_id, and an edit that leaves it out keeps it", async () => {
    const put = await h.call("PUT", "/api/expenses/ex-linked001", { ...body, item_id: "x-1" }, BLAIR);
    expect(put.status).toBe(200);
    expect(put.json.item_id).toBe("x-1");
    const edit = await h.call("PUT", "/api/expenses/ex-linked001", { ...body, amount: 1500 }, { ...BLAIR, headers: { "x-expense-base-version": "1" } });
    expect(edit.status).toBe(200);
    expect(edit.json).toMatchObject({ amount: 1500, item_id: "x-1" });
    // null unlinks it.
    const unlink = await h.call("PUT", "/api/expenses/ex-linked001", { ...body, item_id: null }, { ...BLAIR, headers: { "x-expense-base-version": "2" } });
    expect(unlink.json.item_id).toBeNull();
  });

  it("never links a settle-up payment", async () => {
    const pay = await h.call("PUT", "/api/expenses/ex-linked002", { ...body, kind: "payment", split: ["Alex"], item_id: "x-1" }, BLAIR);
    expect(pay.status).toBe(200);
    expect(pay.json.item_id).toBeNull();
  });
});
