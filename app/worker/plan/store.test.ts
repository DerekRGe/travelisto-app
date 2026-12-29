/**
 * The plan in the trip's database (roadmap 3.1). The done-when: everything the CSV files and day files hold survives the
 * tables, so the files built from what is read back are the files built from the folder.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import { buildPlan } from "../../src/shared/plan/build";
import { ITEM_COLLECTIONS, type PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";
import { IMPORT, PlanStoreError, readPlanSource, writePlanSource } from "./store";

let h: Harness;
const original: PlanSource = readPlanFolder(FIXTURE_ROOT);
/** The plan as the database gives it back: every table present, since the database always has the table (a folder may lack a file). */
const stored: PlanSource = (() => {
  const all = (t: PlanSource["budget"]) => ({ ...t, present: true });
  return {
    ...original,
    items: Object.fromEntries(Object.entries(original.items).map(([k, t]) => [k, all(t)])) as PlanSource["items"],
    prepTasks: all(original.prepTasks),
    prepTips: all(original.prepTips),
    images: all(original.images),
    budget: all(original.budget),
    aliases: all(original.aliases),
    retiredFacts: all(original.retiredFacts),
  };
})();
const opts = { generatedAt: "2026-11-27T00:00:00.000Z", commit: "abc1234" };
const count = async (db: D1Database, table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(() => h.reset());

describe("the plan tables", () => {
  it("hold the fixture plan and give it back unchanged", async () => {
    await writePlanSource(h.tripDb, original, IMPORT);
    expect(await readPlanSource(h.tripDb)).toEqual(stored);
  });

  it("build the same files from the tables as from the folder", async () => {
    await writePlanSource(h.tripDb, original, IMPORT);
    const fromTables = buildPlan(await readPlanSource(h.tripDb), opts);
    const fromFolder = buildPlan(original, opts);
    expect(fromFolder.errors).toEqual([]);
    expect(fromTables.errors).toEqual([]);
    expect(fromTables.files).toEqual(fromFolder.files);
    expect(fromTables.warnings).toEqual(fromFolder.warnings);
    expect(fromTables.counts).toEqual(fromFolder.counts);
  });

  it("are replaced, not added to, by a second write; stamp who wrote the rows", async () => {
    await writePlanSource(h.tripDb, original, IMPORT, "2026-11-27T10:00:00.000Z");
    const smaller = structuredClone(original);
    smaller.items.restaurants.rows = smaller.items.restaurants.rows.slice(0, 1);
    await writePlanSource(h.tripDb, smaller, "account-1", "2026-11-27T11:00:00.000Z");
    expect(await count(h.tripDb, "plan_items")).toBe(ITEM_COLLECTIONS.reduce((n, c) => n + smaller.items[c].rows.length, 0));
    const by = await h.tripDb.prepare("SELECT DISTINCT updated_by_id AS by, updated_at AS at FROM plan_items").all<{ by: string; at: string }>();
    expect(by.results).toEqual([{ by: "account-1", at: "2026-11-27T11:00:00.000Z" }]);
  });

  it("keep a typo'd column visible, so the unknown-column check still fires after a round trip", async () => {
    const typo = structuredClone(original);
    typo.items.hotels.rows[1] = { ...typo.items.hotels.rows[1], nmae: "x" };
    await writePlanSource(h.tripDb, typo, IMPORT);
    expect(buildPlan(await readPlanSource(h.tripDb), opts).errors.join("\n")).toContain('column "nmae"');
  });

  it("refuse a duplicate id across two kinds, and write nothing", async () => {
    await writePlanSource(h.tripDb, original, IMPORT);
    const clash = structuredClone(original);
    clash.items.places.rows.push({ ...clash.items.places.rows[0] ?? { name: "A place" }, id: clash.items.hotels.rows[0].id });
    const err = await writePlanSource(h.tripDb, clash, IMPORT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanStoreError);
    expect((err as PlanStoreError).problems.join("\n")).toContain(`id "${clash.items.hotels.rows[0].id}" is also at research/hotels/options.csv`);
    expect(await readPlanSource(h.tripDb)).toEqual(stored); // the plan that was there is untouched
  });

  it("refuse a row with no id", async () => {
    const missing = structuredClone(original);
    missing.items.hotels.rows[0] = { ...missing.items.hotels.rows[0], id: "" };
    const err = await writePlanSource(h.tripDb, missing, IMPORT).catch((e: unknown) => e);
    expect((err as PlanStoreError).problems).toEqual([expect.stringContaining("research/hotels/options.csv:2: no id")]);
  });

  it("belong to one trip: another trip's database stays empty", async () => {
    await writePlanSource(h.tripDb, original, IMPORT);
    const other = h.tripDbFor("trip-b");
    for (const t of ["plan_items", "plan_days", "plan_pages", "plan_changesets", "plan_budget_rows", "plan_notes"]) expect(await count(other, t), t).toBe(0);
    expect(await readPlanSource(other)).toMatchObject({ days: [], pages: [], notes: [] });
  });
});
