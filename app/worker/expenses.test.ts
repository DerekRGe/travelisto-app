/** Accepted expense revisions are receipts, so an old retry cannot undo a newer mutation. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "./test-harness";
import { tripSettings } from "../src/shared/trip-settings";

let h: Harness;
beforeAll(async () => { h = await createHarness(); }, 60_000);
afterAll(async () => { await h?.dispose(); });
beforeEach(async () => {
  await h.reset();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ amount: 1, base: tripSettings().money.localCurrency, date: "2026-09-29", rates: { AUD: 0.2, USD: 0.14, CAD: 0.2 } }));
});

const path = "/api/expenses/ex-revision1";
const body = (description: string) => ({
  kind: "expense", paid_by: "Alex", amount: 10, currency: tripSettings().money.localCurrency, description,
  category: "food", date: "2026-11-08", split: ["Alex"],
});
const withRev = (revision: string) => ({ headers: { "x-expense-revision": revision } });
const put = (description: string, revision: string) => h.call("PUT", path, body(description), withRev(revision));
const del = (revision: string) => h.call("DELETE", path, undefined, withRev(revision));
const current = () => h.tripDb.prepare("SELECT description FROM expenses WHERE id=?").bind("ex-revision1").first<{ description: string }>();

describe("expense revision receipts", () => {
  it("replaying an old PUT returns the current row without overwriting a newer PUT", async () => {
    expect((await put("Old", "r-old" )).status).toBe(200);
    expect((await put("New", "r-new" )).status).toBe(200);
    const replay = await put("Old", "r-old");
    expect(replay.status).toBe(200);
    expect(replay.json.description).toBe("New");
    expect((await current())?.description).toBe("New");
    const receipts = await h.tripDb.prepare("SELECT revision FROM expense_receipts").all();
    expect(receipts.results).toHaveLength(2);
  });

  it("an old client can't bring back a deleted expense, and replaying the DELETE stays a no-op", async () => {
    await put("First", "r-first");
    expect((await del("r-delete")).status).toBe(200);
    const again = await put("Recreated", "r-recreate");
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "expense_deleted", deleted: true });
    const replay = await del("r-delete");
    expect(replay.status).toBe(200);
    expect(replay.json).toMatchObject({ replayed: true, row: null });
    expect(await current()).toBeNull();
  });

  it("records a keyed DELETE of an absent expense so its retry cannot delete a later row", async () => {
    expect((await del("r-absent")).status).toBe(200);
    await put("Later", "r-later");
    expect((await del("r-absent")).status).toBe(200);
    expect((await current())?.description).toBe("Later");
  });

  it("rejects reusing a key for a different body, id or method", async () => {
    await put("Original", "r-shared");
    expect((await put("Changed", "r-shared")).status).toBe(409);
    expect((await del("r-shared")).status).toBe(409);
    expect((await h.call("PUT", "/api/expenses/ex-revision2", body("Original"), withRev("r-shared"))).status).toBe(409);
    expect((await current())?.description).toBe("Original");
  });

  it("an accepted PUT followed by deletion returns 409 on replay rather than recreating it", async () => {
    await put("Gone", "r-put");
    await del("r-del");
    expect((await put("Gone", "r-put")).status).toBe(409);
    expect(await current()).toBeNull();
  });

  it("keeps legacy requests without a revision header working", async () => {
    expect((await h.call("PUT", path, body("Old"))).status).toBe(200);
    expect((await h.call("PUT", path, body("New"))).status).toBe(200);
    expect((await current())?.description).toBe("New");
    // Version 2 now: a client that can't say what it's based on gets a conflict instead of a blind overwrite.
    const conflict = await h.call("DELETE", path);
    expect(conflict.status).toBe(409);
    expect(conflict.json).toMatchObject({ code: "expense_conflict", row: { description: "New", version: 2 } });
  });

  it("two requests racing with the same revision mutate only once", async () => {
    const [a, b] = await Promise.all([put("Once", "r-race"), put("Once", "r-race")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await current())?.description).toBe("Once");
    expect((await h.tripDb.prepare("SELECT revision FROM expense_receipts").all()).results).toHaveLength(1);
  });

  it("two different bodies racing with one revision accept only the winner", async () => {
    const [a, b] = await Promise.all([put("First", "r-race-different"), put("Second", "r-race-different")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? "First" : "Second";
    expect((await current())?.description).toBe(winner);
    expect((await h.tripDb.prepare("SELECT revision FROM expense_receipts").all()).results).toHaveLength(1);
  });

  it("rolls back the receipt if the expense write fails inside the batch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await h.tripDb.prepare("CREATE TRIGGER reject_expense BEFORE INSERT ON expenses BEGIN SELECT RAISE(ABORT, 'injected expense failure'); END").run();
    try {
      expect((await put("Rejected", "r-rollback")).status).toBe(500);
      expect((await h.tripDb.prepare("SELECT revision FROM expense_receipts WHERE revision='r-rollback'").all()).results).toEqual([]);
      expect(await current()).toBeNull();
    } finally {
      await h.tripDb.prepare("DROP TRIGGER reject_expense").run();
    }
  });
});

describe("F09: row versions and tombstones", () => {
  const withBase = (revision: string, base: number) => ({ headers: { "x-expense-revision": revision, "x-expense-base-version": String(base) } });
  const putAt = (d: string, r: string, b: number) => h.call("PUT", path, body(d), withBase(r, b));
  const delAt = (r: string, b: number) => h.call("DELETE", path, undefined, withBase(r, b));

  it("a new expense starts at version 1 and each write adds one", async () => {
    expect((await putAt("A", "r-1", 0)).json.version).toBe(1);
    expect((await putAt("B", "r-2", 1)).json.version).toBe(2);
  });

  it("edit/edit: the second device gets a 409 with the row and changes nothing", async () => {
    await putAt("Base", "r-1", 0);
    expect((await putAt("Device A", "r-a", 1)).status).toBe(200);
    const b = await putAt("Device B", "r-b", 1);
    expect(b.status).toBe(409);
    expect(b.json).toMatchObject({ code: "expense_conflict", row: { description: "Device A", version: 2 } });
    expect((await current())?.description).toBe("Device A");
    expect((await h.tripDb.prepare("SELECT revision FROM expense_receipts WHERE revision='r-b'").all()).results).toEqual([]);
  });

  it("re-applying on top of the current version, as a new revision, is accepted", async () => {
    await putAt("Base", "r-1", 0);
    await putAt("Device A", "r-a", 1);
    await putAt("Device B", "r-b", 1);
    expect((await putAt("Device B", "r-b2", 2)).json).toMatchObject({ description: "Device B", version: 3 });
  });

  it("edit/delete: an edit cannot resurrect a deleted expense", async () => {
    await putAt("Base", "r-1", 0);
    expect((await delAt("r-del", 1)).status).toBe(200);
    const edit = await putAt("Too late", "r-edit", 1);
    expect(edit.status).toBe(409);
    expect(edit.json).toMatchObject({ code: "expense_deleted", deleted: true });
    expect(await current()).toBeNull();
    const tomb = await h.tripDb.prepare("SELECT version FROM expense_tombstones WHERE id=?").bind("ex-revision1").first<{ version: number }>();
    expect(tomb?.version).toBe(1);
  });

  it("delete/edit: a stale delete does not remove a newer edit", async () => {
    await putAt("Base", "r-1", 0);
    await putAt("Newer", "r-2", 1);
    const stale = await delAt("r-del", 1);
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "expense_conflict", row: { description: "Newer" } });
    expect((await current())?.description).toBe("Newer");
  });

  it("a second delete sees the tombstone", async () => {
    await putAt("Base", "r-1", 0);
    await delAt("r-del", 1);
    expect((await delAt("r-del-2", 1)).json).toMatchObject({ code: "expense_deleted", deleted: true });
  });

  it("a retry after a lost response is idempotent, even once the row has moved on", async () => {
    await putAt("Base", "r-1", 0);
    expect((await putAt("Mine", "r-2", 1)).status).toBe(200);
    await putAt("Later", "r-3", 2);
    const retry = await putAt("Mine", "r-2", 1);
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ description: "Later", version: 3 });
  });

  it("a stale client without a base version may create and change only version 1", async () => {
    const legacy = (d: string, r: string) => h.call("PUT", path, body(d), withRev(r));
    expect((await legacy("One", "r-1")).status).toBe(200);
    expect((await legacy("Two", "r-2")).status).toBe(200);
    const refused = await legacy("Three", "r-3");
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "expense_conflict", row: { version: 2 } });
    expect((await current())?.description).toBe("Two");
  });

  it("two writes racing on one version: exactly one lands, and the loser leaves no receipt", async () => {
    await putAt("Base", "r-1", 0);
    const [a, b] = await Promise.all([putAt("A", "r-a", 1), putAt("B", "r-b", 1)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const receipts = await h.tripDb.prepare("SELECT revision FROM expense_receipts WHERE revision IN ('r-a','r-b')").all();
    expect(receipts.results).toHaveLength(1);
  });

  it("rejects a malformed base version", async () => {
    expect((await h.call("PUT", path, body("x"), { headers: { "x-expense-base-version": "abc" } })).status).toBe(400);
  });
});

describe("triage spend import", () => {
  const imp = (id: string, description = "Taxi ride", extra: Record<string, unknown> = {}) =>
    h.call("PUT", `/api/triage/expenses/${id}`, { expense: { ...body(description), split: ["Alex", "Casey", "Blair"], date: "2026-11-13", ...extra }, created_by: "Alex" }, { triage: true });

  it("needs the triage token", async () => {
    expect((await h.call("GET", "/api/triage/expenses")).status).toBe(401);
    expect((await h.call("PUT", "/api/triage/expenses/ex-import01", { expense: body("x"), created_by: "Alex" })).status).toBe(401);
  });

  it("adds a spend on the given day with a locked rate, and a retry leaves it alone", async () => {
    const first = await imp("ex-import01");
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ id: "ex-import01", date: "2026-11-13", created_by: "Alex", split: ["Alex", "Casey", "Blair"], amount_local: 10, version: 1 });
    const again = await imp("ex-import01", "Changed");
    expect(again.status).toBe(200);
    expect(again.json.description).toBe("Taxi ride");
    const list = await h.call("GET", "/api/triage/expenses", undefined, { triage: true });
    expect(list.json.expenses).toHaveLength(1);
  });

  it("never brings back a spend deleted in the app", async () => {
    await imp("ex-import02");
    expect((await h.call("DELETE", "/api/expenses/ex-import02", undefined, { headers: { "x-expense-base-version": "1" } })).status).toBe(200);
    const again = await imp("ex-import02");
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "expense_deleted" });
  });

  it("rejects people who aren't travelers", async () => {
    expect((await imp("ex-import03", "x", { split: ["Nobody"] })).status).toBe(400);
    const res = await h.call("PUT", "/api/triage/expenses/ex-import04", { expense: body("x"), created_by: "Nobody" }, { triage: true });
    expect(res.status).toBe(400);
  });
});
