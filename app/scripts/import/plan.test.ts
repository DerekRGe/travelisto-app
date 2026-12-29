import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FIXTURE_ROOT } from "../content-root";
import { readPlanFolder } from "../plan-folder";
import { COLUMN_RENAMES, detectColumnSet, mapColumns, knownColumns, ALL_TABLES } from "./column-map";
import { importPlanFolder } from "./plan";

/** A copy of the invented fixture plan in a temp folder. */
const dirs: string[] = [];
function copyOfFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "plan-"));
  dirs.push(dir);
  cpSync(FIXTURE_ROOT, dir, { recursive: true });
  return dir;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A page's `updated` day comes from git history, which a plain copy of a folder does not have. */
const undated = (s: ReturnType<typeof readPlanFolder>) => ({ ...s, pages: s.pages.map(({ updated: _u, ...p }) => p) });

/** Rename columns in a CSV file's header line only. */
function renameHeader(root: string, file: string, names: Record<string, string>) {
  const p = path.join(root, file);
  const text = readFileSync(p, "utf8");
  const nl = text.indexOf("\n");
  const header = text
    .slice(0, nl)
    .split(",")
    .map((c) => names[c] ?? c)
    .join(",");
  writeFileSync(p, header + text.slice(nl));
}

/**
 * The same plan written the way the original column set names things. These literal names are written out here on purpose, not
 * derived from COLUMN_RENAMES, so a wrong or missing entry in the table fails the test.
 */
function toOriginal(root: string) {
  const lang = { name_local: "name_zh", address_local: "address_zh" };
  renameHeader(root, "data/destinations.csv", lang);
  renameHeader(root, "research/hotels/options.csv", { ...lang, est_local_night: "est_cny_night" });
  renameHeader(root, "data/restaurants.csv", { ...lang, price_local_pp: "price_cny_pp" });
  renameHeader(root, "data/shopping.csv", lang);
  renameHeader(root, "data/experiences.csv", { ...lang, price_local_pp: "price_cny_pp" });
  renameHeader(root, "data/transport.csv", { price_local_pp: "price_cny_pp" });
  renameHeader(root, "data/places.csv", lang);
  renameHeader(root, "data/prep-tips.csv", { phrase: "zh" });
  renameHeader(root, "budget/budget.csv", { est_local: "est_cny", actual_local: "actual_cny" });
}

describe("the column mapping", () => {
  it("is a declared table: every entry says why, and the engine knows each target column", () => {
    expect(COLUMN_RENAMES.length).toBe(18);
    for (const r of COLUMN_RENAMES) {
      expect(r.why, `${r.table}.${r.from}`).not.toBe("");
      expect(knownColumns(r.table).has(r.to), `${r.table}.${r.to} is a column of the engine's schema`).toBe(true);
      expect(knownColumns(r.table).has(r.from), `${r.table}.${r.from} is not`).toBe(false);
    }
    expect(ALL_TABLES.length).toBe(13);
  });

  it("maps a plan in the original column names to the plan in neutral names, and buildPlan accepts it", () => {
    const neutral = readPlanFolder(FIXTURE_ROOT);
    const dir = copyOfFixture();
    toOriginal(dir);
    const original = readPlanFolder(dir);
    expect(detectColumnSet(original)).toBe("original");
    expect(original.items.hotels.columns).toContain("name_zh");

    const { source, report } = mapColumns(original);
    expect(report).toMatchObject({ columnSet: "original", unknown: [], conflicts: [] });
    expect(report.renamed.length).toBe(COLUMN_RENAMES.length); // the fixture has every column the table renames
    expect(undated(source)).toEqual(undated(neutral));

    const imported = importPlanFolder(dir);
    expect(imported.errors).toEqual([]);
    expect(imported.columnSet).toBe("original");
    expect(imported.counts).toEqual(importPlanFolder(FIXTURE_ROOT).counts);
  });

  it("leaves a plan that already uses neutral names as it is", () => {
    const neutral = readPlanFolder(FIXTURE_ROOT);
    const { source, report } = mapColumns(neutral);
    expect(report).toEqual({ columnSet: "neutral", renamed: [], unknown: [], conflicts: [] });
    expect(source).toEqual(neutral);
  });

  it("reports a column it cannot place, in the report and as an error of the check: never drops it silently", () => {
    const dir = copyOfFixture();
    toOriginal(dir);
    renameHeader(dir, "research/hotels/options.csv", { rating: "star_rating" });
    const imported = importPlanFolder(dir);
    expect(imported.map.unknown).toEqual(["research/hotels/options.csv: star_rating"]);
    expect(imported.errors.join("\n")).toMatch(/column "star_rating" isn't in the schema/);
  });

  it("reports a table that has both the original and the neutral name of a column", () => {
    const dir = copyOfFixture();
    renameHeader(dir, "data/places.csv", { address_local: "address_zh" });
    const p = path.join(dir, "data/places.csv");
    writeFileSync(p, readFileSync(p, "utf8").replace(/^([^\n]*)/, "$1,address_local"));
    const imported = importPlanFolder(dir);
    expect(imported.map.conflicts.join("\n")).toMatch(/data\/places\.csv: has both "address_zh" and "address_local"/);
    expect(imported.errors.length).toBeGreaterThan(0);
  });
});
