/** The fixture trips' index (fixtures/trips/index.json, roadmap O.16f): every trip folder is listed, each listed trip is a whole plan folder. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FIXTURE_ROOT, readTripSettings } from "./content-root";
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
