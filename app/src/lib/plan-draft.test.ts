import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource } from "@/shared/plan/source";
import { applyOp, begin, checkDraft, type DraftData, draftState, fromAnswer, loadDraft, type PlanOp, publishDraft, requestOf, queueOutcome, rebased, resetDraft, rowKey, settleOp, viewOf } from "./plan-draft";

const restaurant = { id: "lx-fish-grill", status: "chosen", name_en: "Fish Shack", city: "lisbon" };

function draft(): DraftData {
  const source = emptyPlanSource();
  source.items.restaurants = { ...source.items.restaurants, present: true, rows: [restaurant, { id: "ht-cafe", status: "shortlisted", name_en: "Cafe" }] };
  source.budget = { ...source.budget, present: true, rows: [{ item: "Flights", category: "flights" }, { item: "Hotel", category: "hotels" }] };
  source.days = [{ name: "2027-02-09.md", data: { date: "2027-02-09", title: "Arrive", stops: [] }, body: "" }];
  return fromAnswer({
    source,
    version: 1,
    unpublished: 0,
    stamps: { items: { "lx-fish-grill": "t1" }, "prep-tasks": {}, "prep-tips": {}, images: {}, days: { "2027-02-09": "d1" }, changesets: {}, pages: {}, notes: {}, budget: { "11": "b1", "12": "b2" } },
    budgetIds: [11, 12],
  });
}

describe("an op is a request", () => {
  it("an item goes to /items with its kind and the stamp it was read at", () => {
    expect(requestOf({ type: "put", coll: "restaurants", key: "lx-fish-grill", row: restaurant, base: "t1" })).toEqual({ method: "PUT", url: "/api/plan/items/lx-fish-grill", body: { kind: "restaurant", data: restaurant, base: "t1" } });
  });

  it("a prepare task, a budget row, an alias and a page each use the route their table has", () => {
    expect(requestOf({ type: "put", coll: "prep-tasks", key: "pt-1", row: { id: "pt-1" } }).url).toBe("/api/plan/prep-tasks/pt-1");
    expect(requestOf({ type: "put", coll: "budget", key: "12", row: { item: "x" } }).url).toBe("/api/plan/budget/12");
    expect(requestOf({ type: "put", coll: "aliases", key: "ht-cafe/the cafe", row: { id: "ht-cafe", alias: "the cafe" } }).url).toBe("/api/plan/aliases/ht-cafe/the%20cafe");
    expect(requestOf({ type: "put-page", key: "trip/overview.md", data: { title: "T" }, body: "x" })).toMatchObject({ method: "PUT", url: "/api/plan/pages/trip/overview.md" });
  });

  it("a new budget row is a POST, a delete is a DELETE, an order names its collection", () => {
    expect(requestOf({ type: "add-budget", tmp: "tmp-1", row: { item: "x" } })).toEqual({ method: "POST", url: "/api/plan/budget", body: { data: { item: "x" } } });
    expect(requestOf({ type: "delete", coll: "budget", key: "12" })).toEqual({ method: "DELETE", url: "/api/plan/budget/12" });
    expect(requestOf({ type: "order", coll: "restaurants", ids: ["b", "a"] })).toEqual({ method: "PUT", url: "/api/plan/order/restaurants", body: { ids: ["b", "a"] } });
  });

  it("a day sends its front matter and its body", () => {
    expect(requestOf({ type: "put-doc", coll: "days", key: "2027-02-09", data: { date: "2027-02-09" }, body: "words", base: "d1" })).toEqual({ method: "PUT", url: "/api/plan/days/2027-02-09", body: { data: { date: "2027-02-09" }, body: "words", base: "d1" } });
  });

  it("a key is the row's own: an alias is id/alias, a retired fact its pattern", () => {
    expect(rowKey("aliases", { id: "a", alias: "b" })).toBe("a/b");
    expect(rowKey("retired-facts", { pattern: "old price" })).toBe("old price");
    expect(rowKey("restaurants", { id: "r" })).toBe("r");
  });
});

describe("an op is shown at once", () => {
  it("a stale Quick Add and its queued follow-up leave an existing row alone", () => {
    const before = draft();
    const add: PlanOp = { type: "put", coll: "restaurants", key: restaurant.id, row: { ...restaurant, name_en: "New option" }, quickAdd: "quick-add:pending" };
    const edit: PlanOp = { type: "put", coll: "restaurants", key: restaurant.id, row: { ...restaurant, name_en: "Edited new option" }, base: add.quickAdd };
    expect(requestOf(add).body).toMatchObject({ quick_add: true });
    expect(applyOp(before, add)).toBe(before);
    expect(applyOp(before, edit)).toBe(before);

    const empty = applyOp(before, { type: "delete", coll: "restaurants", key: restaurant.id });
    const pending = applyOp(empty, add);
    expect(pending.stamps.items[restaurant.id]).toBe(add.quickAdd);
    expect(applyOp(pending, edit).source.items.restaurants.rows.at(-1)).toEqual(edit.row);
    expect(rebased(edit, add, { updated_at: "t2" })).toMatchObject({ base: "t2" });
  });

  it("changes a row in place and adds a new one at the end", () => {
    const changed = applyOp(draft(), { type: "put", coll: "restaurants", key: "ht-cafe", row: { id: "ht-cafe", status: "chosen", name_en: "Cafe 2" } });
    expect(changed.source.items.restaurants.rows.map((r) => r.name_en)).toEqual(["Fish Shack", "Cafe 2"]);
    const added = applyOp(draft(), { type: "put", coll: "restaurants", key: "new", row: { id: "new", name_en: "New" } });
    expect(added.source.items.restaurants.rows.map((r) => r.id)).toEqual(["lx-fish-grill", "ht-cafe", "new"]);
  });

  it("does not touch the draft it was given", () => {
    const before = draft();
    const snapshot = JSON.stringify(before);
    applyOp(before, { type: "delete", coll: "budget", key: "11" });
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("budget rows are found by their key, removed and reordered with it", () => {
    const changed = applyOp(draft(), { type: "put", coll: "budget", key: "12", row: { item: "Hotel!" } });
    expect(changed.source.budget.rows.map((r) => r.item)).toEqual(["Flights", "Hotel!"]);
    const removed = applyOp(draft(), { type: "delete", coll: "budget", key: "11" });
    expect(removed.source.budget.rows.map((r) => r.item)).toEqual(["Hotel"]);
    expect(removed.budgetIds).toEqual(["12"]);
    const moved = applyOp(draft(), { type: "order", coll: "budget", ids: ["12", "11"] });
    expect(moved.source.budget.rows.map((r) => r.item)).toEqual(["Hotel", "Flights"]);
    expect(moved.budgetIds).toEqual(["12", "11"]);
    const added = applyOp(draft(), { type: "add-budget", tmp: "tmp-x", row: { item: "Taxi" } });
    expect(added.budgetIds).toEqual(["11", "12", "tmp-x"]);
  });

  it("puts a day, a page and a note in the source, and takes a day away", () => {
    const d = applyOp(draft(), { type: "put-doc", coll: "days", key: "2027-02-10", data: { date: "2027-02-10" }, body: "b" });
    expect(d.source.days.map((x) => x.name)).toEqual(["2027-02-09.md", "2027-02-10.md"]);
    expect(applyOp(d, { type: "delete", coll: "days", key: "2027-02-09" }).source.days.map((x) => x.name)).toEqual(["2027-02-10.md"]);
    expect(applyOp(draft(), { type: "put-page", key: "trip/a.md", data: { title: "A" }, body: "x" }).source.pages[0]).toMatchObject({ path: "trip/a.md" });
    expect(applyOp(draft(), { type: "put-note", key: "i18n/glossary.md", body: "x" }).source.notes).toEqual([{ path: "i18n/glossary.md", body: "x" }]);
  });

  it("an order of the wrong ids changes nothing", () => {
    const d = draft();
    expect(applyOp(d, { type: "order", coll: "restaurants", ids: ["ht-cafe"] }).source.items.restaurants.rows.map((r) => r.id)).toEqual(["lx-fish-grill", "ht-cafe"]);
    expect(applyOp(d, { type: "order", coll: "restaurants", ids: ["ht-cafe", "lx-fish-grill"] }).source.items.restaurants.rows.map((r) => r.id)).toEqual(["ht-cafe", "lx-fish-grill"]);
  });
});

describe("the server's answer", () => {
  it("a change that changed something is one more change not published, and the row has its new stamp", () => {
    const op = { type: "put", coll: "restaurants", key: "lx-fish-grill", row: restaurant } as const;
    const d = settleOp(applyOp(draft(), op), op, { changed: true, updated_at: "t2" });
    expect(d.unpublished).toBe(1);
    expect(d.stamps.items["lx-fish-grill"]).toBe("t2");
  });

  it("a write that changed nothing adds nothing", () => {
    const op = { type: "put", coll: "restaurants", key: "lx-fish-grill", row: restaurant } as const;
    expect(settleOp(draft(), op, { changed: false, updated_at: "t1" }).unpublished).toBe(0);
  });

  it("a new budget row gets the key the server made, and its stamp", () => {
    const op = { type: "add-budget", tmp: "tmp-1", row: { item: "x" } } as const;
    const d = settleOp(applyOp(draft(), op), op, { id: "13", changed: true, updated_at: "b3" });
    expect(d.budgetIds).toEqual(["11", "12", "13"]);
    expect(d.stamps.budget["13"]).toBe("b3");
  });

  it("a delete drops the row's stamp", () => {
    const op = { type: "delete", coll: "days", key: "2027-02-09" } as const;
    expect(settleOp(applyOp(draft(), op), op, { removed: true }).stamps.days).toEqual({});
  });
});

describe("the store", () => {
  const current = () => viewOf(draftState());
  const answer = (over: Partial<DraftAnswer> = {}): DraftAnswer => ({ source: draft().source, version: 1, unpublished: 2, stamps: draft().stamps, budgetIds: [11, 12], ...over });
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  beforeEach(() => resetDraft());
  afterEach(() => vi.unstubAllGlobals());

  it("loads the draft, and shows an op at once, until the server answers it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(answer())));
    await loadDraft();
    expect(current()?.unpublished).toBe(2);
    const entry = begin({ type: "put", coll: "restaurants", key: "ht-cafe", row: { id: "ht-cafe", name_en: "Renamed" } });
    expect(current()?.source.items.restaurants.rows[1].name_en).toBe("Renamed");
    entry.settle({ changed: true, updated_at: "t9" });
    expect(current()?.source.items.restaurants.rows[1].name_en).toBe("Renamed");
    expect(current()?.unpublished).toBe(3);
    expect(current()?.stamps.items["ht-cafe"]).toBe("t9");
  });

  it("goes back to what the server has when the server refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(answer())));
    await loadDraft();
    const entry = begin({ type: "delete", coll: "budget", key: "11" });
    expect(current()?.source.budget.rows).toHaveLength(1);
    entry.drop();
    expect(current()?.source.budget.rows).toHaveLength(2);
    expect(current()?.unpublished).toBe(2);
  });

  it("keeps an op that waits on the phone through a reload, and lets it go once the queue reports it delivered", async () => {
    const fetchMock = vi.fn(async () => reply(answer()));
    vi.stubGlobal("fetch", fetchMock);
    await loadDraft();
    const op = { type: "put", coll: "restaurants", key: "ht-cafe", row: { id: "ht-cafe", name_en: "Offline edit" } } as const;
    const entry = begin(op);
    entry.queued();
    queueOutcome({ type: "added", id: "w-1" }, op);
    await loadDraft();
    expect(current()?.source.items.restaurants.rows[1].name_en).toBe("Offline edit");
    fetchMock.mockImplementation(async () => reply(answer({ unpublished: 3 })));
    queueOutcome({ type: "delivered", id: "w-1" }, op);
    await vi.waitFor(() => expect(current()?.source.items.restaurants.rows[1].name_en).toBe("Cafe"));
    expect(current()?.unpublished).toBe(3);
  });

  it("A5: after a reset, an op begun for the last account can't touch the next one's draft", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(answer())));
    await loadDraft();
    const entry = begin({ type: "put", coll: "restaurants", key: "ht-cafe", row: { id: "ht-cafe", name_en: "Last account's" } });
    resetDraft();
    await loadDraft();
    entry.queued();
    entry.settle({ changed: true, updated_at: "t9" });
    expect(current()?.source.items.restaurants.rows[1].name_en).toBe("Cafe");
    expect(current()?.unpublished).toBe(2);
    expect(current()?.stamps.items["ht-cafe"]).toBeUndefined();
  });

  it("a failed read keeps the last draft and says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(answer())));
    await loadDraft();
    vi.stubGlobal("fetch", vi.fn(async () => reply({ error: "no" }, 500)));
    await loadDraft();
    expect(current()?.version).toBe(1);
  });

  it("check posts to /plan/check and publish sends the summary, then reads the draft again", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
        if (url === "/api/plan/check") return reply({ ok: false, errors: ["data/restaurants.csv:2 (x): bad"], warnings: [] });
        if (url === "/api/plan/publish") return reply({ version: 2, warnings: [], changes: 3 });
        return reply(answer({ version: 2, unpublished: 0 }));
      }),
    );
    expect((await checkDraft()).errors).toHaveLength(1);
    expect((await publishDraft("  renamed one place ")).version).toBe(2);
    expect(calls.find((c) => c.url === "/api/plan/publish")?.body).toBe(JSON.stringify({ summary: "renamed one place" }));
    expect(current()?.version).toBe(2);
    expect(current()?.unpublished).toBe(0);
  });
});
