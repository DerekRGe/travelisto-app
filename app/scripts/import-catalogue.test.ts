import path from "node:path";
import { describe, expect, it } from "vitest";
import { seedCatalogueFromSource } from "../src/shared/plan/catalogue";
import { FIXTURE_ROOT } from "./content-root";
import { describeSeed, linkSource, summarise } from "./import/catalogue";
import { readPlanFolder } from "./plan-folder";
import { parseArgs, run } from "./import-trip";

const SETTINGS = path.join(FIXTURE_ROOT, "trip.json");
const noNetwork = (() => Promise.reject(new Error("a dry run must not call the network"))) as typeof fetch;

describe("the importer's catalogue part, on this machine", () => {
  it("a dry run says how many places and of which kinds would be seeded, and never a name or a note", async () => {
    const lines: string[] = [];
    const code = await run([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS], { env: {}, fetch: noNetwork, out: (l) => lines.push(l), now: () => new Date("2026-12-25T00:00:00Z") });
    const text = lines.join("\n");
    expect(code).toBe(0);
    const { entries } = seedCatalogueFromSource(readPlanFolder(FIXTURE_ROOT));
    expect(text).toContain(`Catalogue: ${entries.length} place(s) would be created or matched`);
    expect(text).toMatch(/restaurant 7/);
    const withPhoto = entries.filter((e) => e.photo).length;
    expect(withPhoto).toBeGreaterThan(0);
    expect(text).toContain(`${withPhoto} with a photo that may be shown`);
    expect(entries).not.toHaveLength(0);
    for (const e of entries) expect(text).not.toContain(e.place.name_en);
    expect(text).not.toMatch(/fictional/i);
  });

  it("is part of a full run, can be run alone, and can be opted out", () => {
    expect(parseArgs([FIXTURE_ROOT, "--trip", "t", "--only", "catalogue"]).only).toEqual(["catalogue"]);
    expect(parseArgs([FIXTURE_ROOT, "--trip", "t"]).noCatalogue).toBe(false);
    expect(parseArgs([FIXTURE_ROOT, "--trip", "t", "--no-catalogue"]).noCatalogue).toBe(true);
  });

  it("a dry run with --no-catalogue prints nothing about the catalogue", async () => {
    const lines: string[] = [];
    await run([FIXTURE_ROOT, "--dry-run", "--settings", SETTINGS, "--no-catalogue"], { env: {}, fetch: noNetwork, out: (l) => lines.push(l), now: () => new Date() });
    expect(lines.join("\n")).not.toMatch(/Catalogue/);
  });

  it("links the rows the ids name, once, without changing the plan it was given", () => {
    const source = readPlanFolder(FIXTURE_ROOT);
    const [a, b] = source.items.restaurants.rows;
    b.catalog_id = "cp-aaaaaaaaaa";
    const before = structuredClone(source);
    const out = linkSource(source, { [a.id]: "cp-0123456789", [b.id]: "cp-ffffffffff", "no-such-row": "cp-1111111111" });
    expect(source).toEqual(before);
    expect(out.linked).toBe(1);
    expect(out.source.items.restaurants.rows.find((r) => r.id === a.id)?.catalog_id).toBe("cp-0123456789");
    expect(out.source.items.restaurants.rows.find((r) => r.id === b.id)?.catalog_id).toBe("cp-aaaaaaaaaa"); // never over a link that is there
    expect(out.source.items.restaurants.columns).toContain("catalog_id");
    expect(out.source.items.hotels).toBe(source.items.hotels);
  });

  it("describes a seed by counts: kinds, rows left out by reason, photos with their permission unresolved", () => {
    const source = readPlanFolder(FIXTURE_ROOT);
    source.items.restaurants.rows[1].lat = "";
    source.images.rows = [{ id: source.items.restaurants.rows[0].id, file: "0123456789ab", permission: "unresolved", evidence: "none", checked_on: "2026-11-27" }];
    const { entries, skipped } = seedCatalogueFromSource(source);
    const s = summarise(source, entries, skipped);
    expect(s.skipped).toEqual({ "it has no coordinates": 1 });
    expect(s.unresolvedPhotos).toBe(1);
    expect(s.withPhoto).toBe(0);
    expect(describeSeed(s).join("\n")).toMatch(/rows left out: it has no coordinates 1/);
  });
});
