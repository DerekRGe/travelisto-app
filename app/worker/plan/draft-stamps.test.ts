/**
 * What the edit screens read beside the draft (roadmap 3.3): the stamp of each row, to say which version a write was made from, and the
 * counter of each budget row. And the one list the page form and the write route must agree on: the front matter a page may have.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { readPlanFolder } from "../../scripts/plan-folder";
import { PAGE_FIELDS } from "../../src/lib/plan-fields";
import { createHarness, type Harness } from "../test-harness";
import { PageData } from "./collections";

let h: Harness;
const fixture = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  expect((await h.call("PUT", "/api/plan/source", fixture, ALEX)).status).toBe(200);
});

describe("the draft carries the stamps of its rows", () => {
  it("each row's stamp is what the database has, and a write sent with it is accepted", async () => {
    const draft = await h.call("GET", "/api/plan/draft", undefined, BLAIR);
    const row = fixture.items.restaurants.rows[0];
    const stored = await h.tripDb.prepare("SELECT updated_at FROM plan_items WHERE id=?").bind(row.id).first<{ updated_at: string }>();
    expect(draft.json.stamps.items[row.id]).toBe(stored?.updated_at);
    expect(Object.keys(draft.json.stamps.days)).toEqual(fixture.days.map((d) => d.name.replace(/\.md$/, "")));
    const edit = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, name_en: "Renamed" }, base: draft.json.stamps.items[row.id] }, BLAIR);
    expect(edit.status, edit.text).toBe(200);
    const again = await h.call("GET", "/api/plan/draft", undefined, BLAIR);
    expect(again.json.stamps.items[row.id]).toBe(edit.json.updated_at);
  });

  it("a write made from a stamp that has moved on is refused with the row as it is now", async () => {
    const row = fixture.items.restaurants.rows[0];
    const first = (await h.call("GET", "/api/plan/draft", undefined, BLAIR)).json.stamps.items[row.id];
    expect((await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, name_en: "By Blair" }, base: first }, BLAIR)).status).toBe(200);
    const late = await h.call("PUT", `/api/plan/items/${row.id}`, { kind: "restaurant", data: { ...row, name_en: "By Alex" }, base: first }, ALEX);
    expect(late.status).toBe(409);
    expect(late.json.current.data.name_en).toBe("By Blair");
    expect(late.json.current.updated_at).not.toBe(first);
  });

  it("the budget rows come with their counters, in the order the draft lists them", async () => {
    const draft = await h.call("GET", "/api/plan/draft", undefined, BLAIR);
    expect(draft.json.budgetIds).toHaveLength(fixture.budget.rows.length);
    const rows = (await h.tripDb.prepare("SELECT id FROM plan_budget_rows ORDER BY position").all<{ id: number }>()).results ?? [];
    expect(draft.json.budgetIds).toEqual(rows.map((r) => r.id));
    const edit = await h.call("PUT", `/api/plan/budget/${draft.json.budgetIds[0]}`, { data: { ...fixture.budget.rows[0], notes: "changed" }, base: draft.json.stamps.budget[draft.json.budgetIds[0]] }, BLAIR);
    expect(edit.status, edit.text).toBe(200);
  });
});

describe("the page form and the write route agree", () => {
  it("the front matter a page form has is the front matter the route accepts", () => {
    expect(PAGE_FIELDS.map((f) => f.key).sort()).toEqual(Object.keys(PageData.shape).sort());
  });
});
