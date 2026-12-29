/** Linking a plan to the catalogue it was seeded from (roadmap 3.10): the public-facts whitelist, and that linking changes nothing the plan shows. */
import { describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../../scripts/content-root";
import { readPlanFolder } from "../../../scripts/plan-folder";
import { CATALOG_PLACE_KEYS, type CatalogPlace } from "../catalogue";
import { buildPlan } from "./build";
import { applyCatalogue, placeFromRow, seedCatalogueFromSource } from "./catalogue";
import { ITEM_COLLECTIONS } from "./source";

const fixture = () => readPlanFolder(FIXTURE_ROOT);
const opts = { generatedAt: "2026-11-27T00:00:00.000Z" };

describe("placeFromRow", () => {
  it("takes the public facts of a row and nothing else, and says what a row lacks", () => {
    const row = { ...fixture().items.restaurants.rows[0], notes: "private note", reason: "private reason", price_local_pp: "99", date: "2027-02-09", status: "chosen", suggested_by: "someone" };
    const made = placeFromRow("restaurants", row);
    expect(made.ok).toBe(true);
    if (!made.ok) throw new Error("the row's public facts should have been made");
    expect(Object.keys(made.place).every((k) => (CATALOG_PLACE_KEYS as string[]).includes(k))).toBe(true);
    expect(JSON.stringify(made.place)).not.toMatch(/private|2027|chosen|someone|99/);
    expect(placeFromRow("restaurants", { ...row, lat: "" })).toEqual({ ok: false, why: "it has no coordinates" });
    expect(placeFromRow("restaurants", { ...row, name_en: "" })).toEqual({ ok: false, why: "its name or coordinates are not valid" });
    expect(placeFromRow("transport", row)).toEqual({ ok: false, why: "it is not a place" });
  });
});

describe("linking a seeded plan", () => {
  it("changes nothing the plan shows: the catalogue row was made from the row, so the overlay adds only the link", () => {
    const source = fixture();
    const { entries } = seedCatalogueFromSource(source);
    expect(entries.length).toBeGreaterThan(5);
    // The catalogue as the seed route would hold it: one place per entry (the fixture has no photos, so the trip's own wins trivially).
    const places: CatalogPlace[] = entries.map((e, i) => ({ id: `cp-${i.toString(16).padStart(10, "0")}`, ...e.place }));
    const ids = new Map(entries.map((e, i) => [e.item_id, places[i].id]));

    const linked = structuredClone(source);
    for (const c of ITEM_COLLECTIONS) for (const r of linked.items[c].rows) if (ids.has(r.id)) r.catalog_id = ids.get(r.id) as string;

    const before = buildPlan(source, opts);
    const applied = applyCatalogue(linked, { places, photos: {} });
    expect(applied.problems).toEqual([]);
    const after = buildPlan(applied.source, opts);
    expect(before.errors).toEqual([]);
    expect(after.errors).toEqual([]);

    // Every file is the same once the link itself is taken out of the one that carries it.
    const strip = (text: string) => text.replace(/,?"catalog_id":"cp-[0-9a-f]+"/g, "");
    const files = Object.keys(before.files ?? {}) as (keyof NonNullable<typeof before.files>)[];
    expect(Object.keys(after.files ?? {})).toEqual(files);
    for (const k of files) expect(strip(String(after.files?.[k])), String(k)).toEqual(String(before.files?.[k]));
    expect(JSON.stringify(after.files)).toContain("catalog_id");
  });
});
