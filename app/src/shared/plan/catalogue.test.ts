/** The catalogue and a plan (roadmap 3.5): links resolve at build time, own photos win, and seeding emits public facts only. */
import { describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../../../scripts/content-root";
import { readPlanFolder } from "../../../scripts/plan-folder";
import { CATALOG_PLACE_KEYS, type CatalogPhoto, type CatalogPlace, type CatalogueData, isSamePlace, nameKey } from "../catalogue";
import { Hotel } from "../schema";
import { buildPlan } from "./build";
import { applyCatalogue, seedCatalogueFromSource, showablePhoto } from "./catalogue";
import type { PlanSource, Row } from "./source";

/** The fixture plan with no photo of its own: these tests are about the catalogue's. */
const fixture = (): PlanSource => {
  const source = readPlanFolder(FIXTURE_ROOT);
  return { ...source, images: { ...source.images, rows: [] } };
};
const opts = { generatedAt: "2026-11-27T00:00:00.000Z" };

const PLACE: CatalogPlace = { id: "cp-0a1b2c3d4e", kind: "restaurant", name_en: "Shared Fish Shack", name_local: "Barraca Partilhada", address_local: "9 Pier Road", lat: 38.6, lng: -8.3 };
const PHOTO: CatalogPhoto = { file: "0123456789ab", permission: "public-domain", license: "CC0", source_url: "https://example.test/p", modifications: "cropped", evidence: "page says CC0", checked_on: "2026-11-27", credit: "Photo: A. Person" };
const UNRESOLVED: CatalogPhoto = { file: "ba9876543210", permission: "unresolved", evidence: "no licence found", checked_on: "2026-11-27" };
const catalogue = (photos: CatalogPhoto[] = [PHOTO]): CatalogueData => ({ places: [PLACE], photos: { [PLACE.id]: photos } });

/** The fixture plan with its first restaurant linked to PLACE. */
function linked(): { source: PlanSource; id: string; row: () => Row } {
  const source = fixture();
  const first = source.items.restaurants.rows[0];
  first.catalog_id = PLACE.id;
  return { source, id: first.id, row: () => first };
}

describe("applyCatalogue", () => {
  it("overlays the catalogue's public facts onto a linked row, and leaves the rest of the row alone", () => {
    const { source, id } = linked();
    const before = structuredClone(source);
    const out = applyCatalogue(source, catalogue());
    expect(out.problems).toEqual([]);
    const row = out.source.items.restaurants.rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ name_en: "Shared Fish Shack", name_local: "Barraca Partilhada", address_local: "9 Pier Road", lat: "38.6", lng: "-8.3", status: "chosen", cuisine: "Seafood" });
    // the input is not changed, and other rows are the same objects
    expect(source).toEqual(before);
    expect(out.source.items.restaurants.rows[1]).toBe(source.items.restaurants.rows[1]);
  });

  it("only overlays the fields a collection has: a destination takes no address", () => {
    const source = fixture();
    source.items.destinations.rows[0].catalog_id = PLACE.id;
    const out = applyCatalogue(source, catalogue());
    const row = out.source.items.destinations.rows[0];
    expect(row.name_en).toBe("Shared Fish Shack");
    expect(row).not.toHaveProperty("address_local");
  });

  it("supplies the place's first showable photo as the item's image when the trip has none of its own", () => {
    const { source, id } = linked();
    const out = applyCatalogue(source, catalogue([UNRESOLVED, PHOTO]));
    expect(out.source.images.rows).toEqual([{ id, file: PHOTO.file, credit: "Photo: A. Person", license: "CC0", source_url: "https://example.test/p", modifications: "cropped", permission: "public-domain", evidence: "page says CC0", checked_on: "2026-11-27" }]);
    expect(out.source.images.present).toBe(true);
  });

  it("never supplies a photo whose permission is unresolved", () => {
    const { source } = linked();
    expect(applyCatalogue(source, catalogue([UNRESOLVED])).source.images.rows).toEqual([]);
  });

  it("lets the trip's own image win", () => {
    const { source, id } = linked();
    source.images = { ...source.images, present: true, columns: ["id", "file", "permission", "evidence", "checked_on", "license", "source_url", "modifications"], rows: [{ id, file: "aaaaaaaaaaaa", permission: "public-domain", license: "CC0", source_url: "https://example.test/own", modifications: "none", evidence: "own", checked_on: "2026-11-24" }] };
    const out = applyCatalogue(source, catalogue());
    expect(out.source.images.rows.map((r) => r.file)).toEqual(["aaaaaaaaaaaa"]);
  });

  it("reports a catalog_id that is not in the catalogue, naming the row, and leaves the row as it was", () => {
    const { source, id, row } = linked();
    row().catalog_id = "cp-ffffffffff";
    const out = applyCatalogue(source, catalogue());
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toContain(id);
    expect(out.problems[0]).toContain("cp-ffffffffff");
    expect(out.source.items.restaurants.rows.find((r) => r.id === id)).toEqual(row());
  });

  it("refuses a link on a transport leg", () => {
    const source = fixture();
    source.items.transport.rows[0].catalog_id = PLACE.id;
    expect(applyCatalogue(source, catalogue()).problems[0]).toContain("cannot link");
  });

  it("builds a plan with no errors that shows the catalogue's name (and the schema takes catalog_id)", () => {
    const { source, id } = linked();
    expect(Hotel.safeParse({ ...source.items.hotels.rows[0], catalog_id: "not-an-id" }).success).toBe(false);
    const out = applyCatalogue(source, catalogue());
    const built = buildPlan(out.source, opts);
    expect(built.errors).toEqual([]);
    const content = JSON.parse(built.files!.content) as { restaurants: { id: string; name_en: string; catalog_id?: string }[]; images: Record<string, { file: string }> };
    expect(content.restaurants.find((r) => r.id === id)?.name_en).toBe("Shared Fish Shack");
    expect(content.images[id]?.file).toBe(PHOTO.file);
  });

  it("does not put the link in what followers get", () => {
    const { source } = linked();
    const built = buildPlan(applyCatalogue(source, catalogue()).source, opts);
    expect(built.errors).toEqual([]);
    expect(built.files!.family).not.toContain("catalog_id");
    expect(built.files!.family).not.toContain(PLACE.id);
  });
});

describe("seedCatalogueFromSource", () => {
  it("emits only the public facts, never a note, reason, price, date, status or who suggested it", () => {
    const source = fixture();
    const { entries, skipped } = seedCatalogueFromSource(source);
    expect(entries.length).toBeGreaterThan(5);
    expect(skipped.every((s) => s.item_id && s.why)).toBe(true);
    for (const e of entries) {
      expect(Object.keys(e).filter((k) => k !== "photo").sort()).toEqual(["item_id", "place"]);
      for (const k of Object.keys(e.place)) expect(CATALOG_PLACE_KEYS as string[], `${e.item_id}: ${k}`).toContain(k);
    }
    // The exact set of keys that can appear: a new private column cannot leak into the catalogue by being added to a row.
    expect([...new Set(entries.flatMap((e) => Object.keys(e.place)))].sort()).toEqual(["address_local", "kind", "lat", "lng", "name_en"]);
    const text = JSON.stringify(entries);
    for (const private_ of ["A fictional shack", "Claude", "2027-02-09", "15-25", "chosen", "shortlisted", "research/destinations"]) expect(text).not.toContain(private_);
  });

  it("maps each collection to a kind, skips transport legs and linked rows, and reports a row with no coordinates", () => {
    const source = fixture();
    source.items.restaurants.rows[0].catalog_id = PLACE.id;
    source.items.restaurants.rows[1].lat = "";
    const { entries, skipped } = seedCatalogueFromSource(source);
    const byId = new Map(entries.map((e) => [e.item_id, e.place]));
    expect(byId.has(source.items.restaurants.rows[0].id)).toBe(false);
    expect(skipped).toEqual([{ item_id: source.items.restaurants.rows[1].id, why: "it has no coordinates" }]);
    expect(byId.get(source.items.destinations.rows[0].id)?.kind).toBe("destination");
    expect(byId.get(source.items.hotels.rows[0].id)?.kind).toBe("stay");
    expect(byId.get("lx-tile-museum")?.kind).toBe("sight");
    expect(byId.get("lx-belem-walk")?.kind).toBe("activity");
    expect(byId.get("lx-airport")?.kind).toBe("airport");
    for (const t of source.items.transport.rows) expect(byId.has(t.id)).toBe(false);
  });

  it("carries a showable photo with its whole permission record, and leaves an unresolved one behind", () => {
    const source = fixture();
    const [a, b] = source.items.restaurants.rows;
    source.images.rows = [
      { id: a.id, file: PHOTO.file, credit: "Photo: A. Person", license: "CC0", source_url: "https://example.test/p", modifications: "cropped", permission: "public-domain", evidence: "page says CC0", checked_on: "2026-11-27" },
      { id: b.id, file: UNRESOLVED.file, permission: "unresolved", evidence: "none", checked_on: "2026-11-27" },
    ];
    const { entries } = seedCatalogueFromSource(source);
    expect(entries.find((e) => e.item_id === a.id)?.photo).toEqual(PHOTO);
    expect(entries.find((e) => e.item_id === b.id)?.photo).toBeUndefined();
  });

  it("carries a photo shown on its credit and source into the catalogue, and leaves one without all three behind (decided 2026-12-10)", () => {
    const source = fixture();
    const [a, b, c] = source.items.restaurants.rows;
    expect(c, "the fixture has a third restaurant").toBeDefined();
    const credited = { file: PHOTO.file, credit: "Photo: Example Guide", source_url: "https://example.test/p", permission: "credited", checked_on: "2026-12-03" } as const;
    source.images.rows = [
      { id: a.id, ...credited },
      { id: b.id, ...credited, file: UNRESOLVED.file, credit: "" },
      ...(c ? [{ id: c.id, ...credited, file: "aaaaaaaaaaaa", source_url: "" }] : []),
    ];
    const { entries } = seedCatalogueFromSource(source, source.images.rows, "credited");
    expect(entries.find((e) => e.item_id === a.id)?.photo).toEqual(credited);
    expect(entries.find((e) => e.item_id === b.id)?.photo).toBeUndefined();
    expect(entries.find((e) => e.item_id === c!.id)?.photo).toBeUndefined();
    // Under the default photo rule (roadmap O.9) the place goes in and its credited photo does not; an uploaded one never does.
    const open = seedCatalogueFromSource(source);
    expect(open.entries.find((e) => e.item_id === a.id)).toBeDefined();
    expect(open.entries.find((e) => e.item_id === a.id)?.photo).toBeUndefined();
    source.images.rows = [{ id: a.id, file: PHOTO.file, permission: "uploaded", uploaded_by: "acc_blair", checked_on: "2026-12-08" }];
    expect(seedCatalogueFromSource(source, source.images.rows, "credited").entries.find((e) => e.item_id === a.id)?.photo).toBeUndefined();
    // A credited photo may be the one a place shows; an unresolved one never is.
    expect(showablePhoto([UNRESOLVED, credited])).toEqual(credited);
  });
});

describe("duplicates", () => {
  it("compares names without case, accents or punctuation, and by distance", () => {
    expect(nameKey("Café  du Port!")).toBe(nameKey("cafe du port"));
    const a = { name_en: "Cafe du Port", lat: 10, lng: 20 };
    expect(isSamePlace(a, { name_en: "CAFÉ DU PORT", lat: 10.001, lng: 20 })).toBe(true); // about 110 m
    expect(isSamePlace(a, { name_en: "Cafe du Port", lat: 10.003, lng: 20 })).toBe(false); // about 330 m
    expect(isSamePlace(a, { name_en: "Another Cafe", lat: 10, lng: 20 })).toBe(false);
  });
});
