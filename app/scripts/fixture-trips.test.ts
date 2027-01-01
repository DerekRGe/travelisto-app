/** The fixture trips' index (fixtures/trips/index.json, roadmap O.16f): every trip folder is listed, each listed trip is a whole plan folder. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import { APP_DIR, FIXTURE_ROOT, readTripSettings } from "./content-root";
import { FIXTURE_TRIPS, FIXTURE_TRIPS_DIR, fixtureRoot, PRIMARY_FIXTURE, previewHostname, readFixtureTrips } from "./fixture-trips";
import { readPreviewSamples } from "./preview-content";
import type { Theme } from "../src/shared/theme";
import { GALLERY } from "../src/shared/theme-presets";
import { fixtureTripId, fixtureTripsSql, seedTripSql, tripLook } from "./trip-seed";

describe("the fixture trips", () => {
  it("lists every trip folder, and only those", () => {
    const folders = readdirSync(FIXTURE_TRIPS_DIR).filter((n) => statSync(path.join(FIXTURE_TRIPS_DIR, n)).isDirectory());
    expect(FIXTURE_TRIPS.map((t) => t.name).sort()).toEqual(folders.sort());
  });

  it("has one primary trip, and it is the checks' default plan", () => {
    expect(FIXTURE_TRIPS.filter((t) => t.primary)).toEqual([PRIMARY_FIXTURE]);
    expect(FIXTURE_ROOT).toBe(PRIMARY_FIXTURE.root);
    expect(fixtureRoot(PRIMARY_FIXTURE.name)).toBe(PRIMARY_FIXTURE.root);
    expect(() => fixtureRoot("no-such-trip")).toThrow(/No fixture trip "no-such-trip"/);
  });

  it("gives each trip valid settings, its own browser-storage prefix, and a preview.json the preview can write", () => {
    const prefixes = FIXTURE_TRIPS.map((t) => readTripSettings(t.root).storagePrefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const t of FIXTURE_TRIPS) expect(() => readPreviewSamples(t.root), t.name).not.toThrow();
  });

  it("refuses an index with no primary trip, or two, or a name twice", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fixture-index-"));
    try {
      const write = (trips: unknown[]) => writeFileSync(path.join(dir, "index.json"), JSON.stringify({ trips }));
      const trip = (name: string, primary?: boolean) => ({ name, shape: "one-base", summary: "A trip.", ...(primary === undefined ? {} : { primary }) });
      write([trip("aa"), trip("bb")]);
      expect(() => readFixtureTrips(dir)).toThrow(/exactly one trip is primary/);
      write([trip("aa", true), trip("bb", true)]);
      expect(() => readFixtureTrips(dir)).toThrow(/exactly one trip is primary/);
      write([trip("aa", true), trip("aa")]);
      expect(() => readFixtureTrips(dir)).toThrow(/each trip's name once/);
      write([trip("aa", true), trip("bb")]);
      mkdirSync(path.join(dir, "bb"));
      expect(readFixtureTrips(dir).map((t) => [t.name, t.primary, t.root])).toEqual([
        ["aa", true, path.join(dir, "aa")],
        ["bb", false, path.join(dir, "bb")],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("each made-up trip's plan", () => {
  // Its own process: a plan's settings are read once, when the modules load. Only the primary trip's plan is built by the other checks.
  it.concurrent.each(FIXTURE_TRIPS.map((t) => [t.name, t.root]))("%s is one the app accepts (npm run validate)", async (_name, root) => {
    const said = await new Promise<string>((resolve) => {
      execFile(path.join(APP_DIR, "node_modules", ".bin", "tsx"), ["scripts/build-content.ts", "--check"], { cwd: APP_DIR, env: { ...process.env, TRIP_REPO: root } }, (e, out, err) => resolve(e ? `${out}${err}` || e.message : ""));
    });
    expect(said).toBe("");
  }, 60_000);
});

describe("the prices of a made-up trip", () => {
  const csv = (root: string, file: string) => Papa.parse<Record<string, string>>(readFileSync(path.join(root, file), "utf8"), { header: true, skipEmptyLines: true }).data;
  const SIZE: Record<string, number> = { three: 3, four: 4 };
  for (const t of FIXTURE_TRIPS)
    it(`${t.name}: a budget line "for three" or "for four" is that many of the price each person pays`, () => {
      const price = new Map(csv(t.root, "data/experiences.csv").map((x) => [x.id, Number(x.price_local_pp)]));
      const lines = csv(t.root, "budget/budget.csv").flatMap((l) => {
        const size = SIZE[/ for (three|four)$/.exec(l.item)?.[1] ?? ""];
        return size && price.has(l.item_id) ? [[l.item, Number(l.est_local), size * price.get(l.item_id)!]] : [];
      });
      expect(lines.filter(([, budget, sum]) => budget !== sum)).toEqual([]);
    });

  it("calgary-visit: everything is for the four of them, and a canoe's price is shared, not each person's", () => {
    const { root } = FIXTURE_TRIPS.find((t) => t.name === "calgary-visit")!;
    const budget = csv(root, "budget/budget.csv");
    // Each by its item, so a lost or mistyped id cannot take a line out of the sum above.
    expect(budget.filter((l) => l.category === "experiences" && / for four$/.test(l.item)).map((l) => l.item_id).sort()).toEqual(["bn-gondola", "cg-heritage-village", "dr-tyrrell"]);
    const canoe = Number(budget.find((l) => l.item_id === "ll-canoe")!.est_local);
    expect(Number(csv(root, "data/experiences.csv").find((x) => x.id === "ll-canoe")!.price_local_pp)).toBe(Math.round(canoe / 4));
  });
});

describe("the local preview's other trips", () => {
  it("serves the primary trip at localhost and every other at its own name under .localhost", () => {
    expect(previewHostname({ name: "lisbon-porto", primary: true })).toBe("localhost");
    expect(previewHostname({ name: "osaka-days", primary: false })).toBe("osaka-days.localhost");
  });

  it("seeds every trip but the primary one, each as its own trip with its own settings", () => {
    const other = { ...PRIMARY_FIXTURE, name: "second-shape", primary: false };
    const { sql, ids } = fixtureTripsSql([PRIMARY_FIXTURE, other]);
    expect(ids).toEqual([fixtureTripId("second-shape")]);
    expect(ids[0]).toMatch(/^local-/); // the seed's DELETE of `local-%` rows clears it on the next run
    expect(sql).toContain("'second-shape.localhost'");
    expect(sql).not.toContain("'localhost'");
    expect(sql.trim().split("\n")).toHaveLength(1);
    expect(fixtureTripsSql([PRIMARY_FIXTURE])).toEqual({ sql: "", ids: [] });
  });
});

describe("each fixture trip's own look", () => {
  const looks = FIXTURE_TRIPS.map((t) => ({ name: t.name, ...tripLook(t.root) }));

  it("is a theme.json of its own that the theme schema accepts, with its own backdrop and drawing", () => {
    expect(looks).not.toHaveLength(0);
    for (const l of looks) {
      expect(l.id, `${l.name}: add fixtures/trips/${l.name}/theme.json`).toBeNull();
      expect([l.name, l.theme.backdrop, l.theme.hero]).toEqual([l.name, "own", "own"]);
    }
  });

  it("differs from every other fixture trip and gallery look: accent, heading font, backdrop and drawing", () => {
    const all = [...looks.map((l) => ({ name: l.name, theme: l.theme })), ...GALLERY.map((g) => ({ name: g.id, theme: g.theme }))];
    for (const key of [(t: Theme) => t.light.accent, (t: Theme) => t.dark.accent, (t: Theme) => JSON.stringify(t.art?.backdrop ?? t.backdrop), (t: Theme) => JSON.stringify(t.art?.hero ?? t.hero)]) {
      const seen = new Map<string, string>();
      for (const { name, theme } of all) {
        const k = key(theme);
        expect(seen.get(k), `${name} repeats ${seen.get(k)}'s ${k.slice(0, 40)}`).toBeUndefined();
        seen.set(k, name);
      }
    }
    expect(new Set(looks.map((l) => l.theme.headingFont)).size).toBe(looks.length);
    expect(new Set(looks.map((l) => `${l.theme.headingFont}/${l.theme.bodyFont}`)).size).toBe(looks.length);
  });

  it("is the look the seed gives the trip", () => {
    const theme = looks.find((l) => l.name === PRIMARY_FIXTURE.name)!.theme;
    expect(seedTripSql(PRIMARY_FIXTURE.root, ["localhost"])).toContain(JSON.stringify(theme).replaceAll("'", "''"));
    expect(fixtureTripsSql().sql).toContain(JSON.stringify(looks.find((l) => !FIXTURE_TRIPS.find((t) => t.name === l.name)!.primary)!.theme));
  });
});
