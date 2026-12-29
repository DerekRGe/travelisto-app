/**
 * The seam between the two homes of data (worker/table-homes.ts): `tripData()` is the trip in scope's own database,
 * `env.DB` the shared one; files are prefixed with whose they are; the tick's D1 budget counts the shared D1 only.
 * Isolation of two trips through real routes is in worker/trips.test.ts (Node) and worker/trip-db/isolation.test.ts (workerd).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { d1Room, d1Usage, isTickDb, markTickData, metered } from "./d1-budget";
import { hasFiles, SHARED_PREFIX, sharedFiles, tripFiles, tripPrefix } from "./files";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";
import { currentTripId, tripData } from "./trip-context";
import { tripDb } from "./trip-db/remote-d1";
import { StandInNamespace } from "./trip-db/test-stand-in";
import { fixtureSettings } from "../src/test/trip-settings";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
  await h.addTrip("beta", "beta.test", { ...fixtureSettings(), name: "Beta" });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(() => h.reset());

describe("tripData()", () => {
  it("throws outside a trip's scope, and is that trip's database inside it", async () => {
    expect(() => tripData()).toThrow(/No trip is in scope/);
    expect(currentTripId()).toBeUndefined();
    await h.inTrip(async () => {
      expect(currentTripId()).toBe(FIXTURE_TRIP.id);
      await tripData().prepare("INSERT INTO meta (key,value,updated_at) VALUES ('who','fixture','t')").run();
    });
    await h.inTrip(async () => {
      expect(currentTripId()).toBe("beta");
      expect(await tripData().prepare("SELECT value FROM meta WHERE key='who'").first()).toBeNull(); // not the fixture trip's row
    }, "beta.test");
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='who'").first("value")).toBe("fixture");
  });

  it("keeps two trips apart while their requests interleave", async () => {
    await Promise.all(
      ["fixture", "beta"].map((id) =>
        h.inTrip(
          async () => {
            await new Promise((r) => setTimeout(r, id === "beta" ? 5 : 0));
            await tripData().prepare("INSERT INTO meta (key,value,updated_at) VALUES ('who',?,'t')").bind(currentTripId()).run();
          },
          id === "beta" ? "beta.test" : FIXTURE_TRIP.hostname,
        ),
      ),
    );
    expect(await h.tripDb.prepare("SELECT value FROM meta WHERE key='who'").first("value")).toBe("fixture");
    expect(await h.tripDbFor("beta").prepare("SELECT value FROM meta WHERE key='who'").first("value")).toBe("beta");
  });
});

describe("a statement goes to the home of its table", () => {
  it("a trip database refuses a shared table by name, with the way out (this runs in production too)", () => {
    const d = tripDb({ TRIP_DB: new StandInNamespace() as never }, "x");
    expect(() => d.prepare("SELECT * FROM trips")).toThrow(/Table trips lives in the shared database.*env\.DB/);
    expect(() => d.prepare("INSERT INTO log_lines (ts) VALUES (?)")).toThrow(/log_lines/);
    expect(() => d.prepare("SELECT * FROM expenses")).not.toThrow();
  });

  it("the harness refuses the other mistake: trip data through the shared database", () => {
    expect(() => h.db.prepare("SELECT * FROM expenses")).toThrow(/table expenses belongs in the trip's own database/);
    expect(() => h.env.DB.prepare("DELETE FROM votes")).toThrow(/belongs in the trip's own database/);
    h.db.prepare("SELECT * FROM trips"); // shared: fine
    // The refusal is also recorded, so a caller that swallows the error (a fail-soft read) still fails its test: this test empties the record.
    expect(h.refused).toHaveLength(2);
    h.refused.splice(0);
  });

  it("the harness notices a whole number bound into a TEXT column", async () => {
    await h.tripDb.prepare("INSERT INTO meta (key,value,updated_at) VALUES ('n',?,'t')").bind(3).run();
    const ns = new StandInNamespace();
    expect(ns.integralRealsInText()).toEqual([]);
    await tripDb({ TRIP_DB: ns as never }, "r").prepare("INSERT INTO meta (key,value,updated_at) VALUES ('n',?,'t')").bind(3).run();
    expect(ns.integralRealsInText()).toEqual([expect.stringContaining("meta.value of trip r holds '3.0'")]);
    await h.tripDb.prepare("DELETE FROM meta WHERE key='n'").run(); // this test's own mistake must not fail the test itself
  });
});

describe("files are prefixed with whose they are", () => {
  it("a trip's files live under trips/<id>/, are invisible to another trip, and shared files live under shared/", async () => {
    expect(hasFiles(h.env)).toBe(true);
    await h.inTrip(async () => {
      await tripFiles(h.env).put("journal/p1/a", "A-bytes");
    });
    await h.inTrip(async () => {
      await tripFiles(h.env).put("journal/p1/a", "B-bytes");
    }, "beta.test");
    await sharedFiles(h.env).put("link-preview/abc", "S");

    const keys = (await h.files.list({ prefix: "" })).objects.map((o) => o.key);
    expect(keys).toEqual(expect.arrayContaining([`${tripPrefix(FIXTURE_TRIP.id)}journal/p1/a`, `${tripPrefix("beta")}journal/p1/a`, `${SHARED_PREFIX}link-preview/abc`]));
    expect(await h.inTrip(async () => (await tripFiles(h.env).get("journal/p1/a"))?.text())).toBe("A-bytes");
    expect(await h.inTrip(async () => (await tripFiles(h.env).get("journal/p1/a"))?.text(), "beta.test")).toBe("B-bytes");
    // Listing a trip's files never shows another's, and returns logical keys.
    expect(await h.inTrip(async () => (await tripFiles(h.env).list({ prefix: "journal/" })).objects.map((o) => o.key))).toEqual(["journal/p1/a"]);
    // A key that tries to climb out stays inside the trip's prefix (it is a key, never a path).
    await h.inTrip(async () => {
      await tripFiles(h.env).put("../beta/journal/p1/a", "evil");
    });
    expect(await h.inTrip(async () => (await tripFiles(h.env).get("journal/p1/a"))?.text(), "beta.test")).toBe("B-bytes");
    expect(await h.files.head(`${tripPrefix(FIXTURE_TRIP.id)}../beta/journal/p1/a`)).not.toBeNull();
  });

  it("a trip's files cannot be reached outside a trip's scope", () => {
    expect(() => tripFiles(h.env)).toThrow(/No trip is in scope/);
  });
});

describe("the tick's D1 budget counts the shared database only", () => {
  it("counts shared statements, and leaves a trip database's alone", async () => {
    const m = metered({ ...h.env, D1_QUERY_LIMIT: "20" });
    expect(isTickDb(m.DB)).toBe(true);
    expect(d1Room(m, 1)).toBe(true);
    for (let i = 0; i < 10; i++) await m.DB.prepare("SELECT 1").first();
    expect(d1Usage(m)).toMatchObject({ used: 10, limit: 20 });
    expect(d1Room(m, 2)).toBe(true);
    expect(d1Room(m, 3)).toBe(false); // 10 + 3 > 20 - the 8 kept back for the tick's own log lines
    // The trip's own database: any number of statements, not counted.
    await h.inTrip(async () => {
      for (let i = 0; i < 40; i++) await tripData().prepare("SELECT 1").first();
    });
    expect(d1Usage(m)?.used).toBe(10);
  });

  it("a trip's database handle that the tick marked counts as the tick's, so what is read once per tick stays read", async () => {
    await h.inTrip(async () => {
      const db = tripData();
      expect(isTickDb(db)).toBe(false);
      markTickData(db);
      expect(isTickDb(db)).toBe(true);
    });
  });
});
