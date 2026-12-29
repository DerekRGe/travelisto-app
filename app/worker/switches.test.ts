/**
 * Feature switches through the real Worker (roadmap O.11): `/api/me` carries the trip's switch states, a platform admin turns one on for one
 * trip before its release and back off (recorded, and seen on that trip only), nobody else can, and the local preview has them all on.
 * The declared list is replaced here by two switches, one waiting for release 99.0 and one out since 0.1.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import type { Me } from "../src/shared/api";
import type { AdminTripDetail, AdminTripSwitch } from "../src/shared/portal";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

vi.mock("../src/shared/switches", async (orig) => ({
  ...(await orig<typeof import("../src/shared/switches")>()),
  SWITCHES: { "new-map": { release: "99.0", what: "A new route map" }, "out-already": { release: "0.1", what: "Released long ago" } },
}));

let h: Harness;
const PORTAL = "portal.test";
const OTHER = { id: "other-trip", host: "other.test" };
const ADMIN = "alex@example.com"; // platform admin and a member of the fixture trip
const MEMBER = "blair@example.com"; // a member, not a platform admin

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(OTHER.id, OTHER.host, { ...readTripSettings(), name: "Other Trip" });
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PORTAL_HOST = PORTAL;
  h.env.DEV_PANEL = undefined;
  await h.db.prepare("DELETE FROM trip_switches").run();
  await h.db.prepare("DELETE FROM admin_changes").run();
});

const me = async (host: string = FIXTURE_TRIP.hostname) => ((await h.call("GET", "/api/me", undefined, { as: MEMBER, host })).json as Me).switches;
const turn = (trip: string, name: string, on: boolean, as = ADMIN) => h.call("PUT", `/api/admin/trips/${trip}/switches/${name}`, { on }, { as, host: PORTAL });

describe("feature switches", () => {
  it("are off before their release and on after it, in /api/me", async () => {
    expect(await me()).toEqual({ "new-map": false, "out-already": true });
  });

  it("a platform admin turns one on for one trip early, and back off; each change is recorded", async () => {
    const on = await turn(FIXTURE_TRIP.id, "new-map", true);
    expect(on.status).toBe(200);
    const list = (on.json as { switches: AdminTripSwitch[] }).switches;
    expect(list.find((s) => s.name === "new-map")).toEqual({ name: "new-map", what: "A new route map", release: "99.0", released: false, early: true, on: true });
    expect(await me()).toEqual({ "new-map": true, "out-already": true });
    expect(await me(OTHER.host)).toEqual({ "new-map": false, "out-already": true }); // that trip only

    const row = await h.db.prepare("SELECT trip_id, name, turned_on_by FROM trip_switches").first<{ trip_id: string; name: string; turned_on_by: string }>();
    expect(row).toMatchObject({ trip_id: FIXTURE_TRIP.id, name: "new-map", turned_on_by: h.id("Alex") });
    const detail = (await h.call("GET", `/api/admin/trips/${FIXTURE_TRIP.id}`, undefined, { as: ADMIN, host: PORTAL })).json as AdminTripDetail;
    expect(detail.switches?.map((s) => [s.name, s.on])).toEqual([["new-map", true], ["out-already", true]]);
    expect(detail.changes[0]).toMatchObject({ action: "switch_on", fields: ["new-map"] });

    expect((await turn(FIXTURE_TRIP.id, "new-map", false)).status).toBe(200);
    expect(await me()).toEqual({ "new-map": false, "out-already": true });
    const actions = await h.db.prepare("SELECT action FROM admin_changes WHERE trip_id=? ORDER BY at").bind(FIXTURE_TRIP.id).all<{ action: string }>();
    expect(actions.results.map((r) => r.action)).toEqual(["switch_on", "switch_off"]);
  });

  it("only a platform admin may turn one on, and only a declared switch on a known trip", async () => {
    expect((await turn(FIXTURE_TRIP.id, "new-map", true, MEMBER)).status).toBe(403);
    expect((await turn(FIXTURE_TRIP.id, "no-such-switch", true)).status).toBe(404);
    expect((await turn("no-such-trip", "new-map", true)).status).toBe(404);
    expect((await h.call("PUT", `/api/admin/trips/${FIXTURE_TRIP.id}/switches/new-map`, { on: "yes" }, { as: ADMIN, host: PORTAL })).status).toBe(400);
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM trip_switches").first<{ n: number }>()).toEqual({ n: 0 });
  });

  it("a change and its audit row are one write: when the audit row fails nothing changes, and a retry records it", async () => {
    await h.db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON admin_changes BEGIN SELECT RAISE(ABORT, 'audit down'); END");
    let failed: Awaited<ReturnType<typeof turn>>;
    try {
      failed = await turn(FIXTURE_TRIP.id, "new-map", true);
    } finally {
      await h.db.exec("DROP TRIGGER fail_audit");
    }
    expect(failed.status).toBe(500);
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM trip_switches").first<{ n: number }>()).toEqual({ n: 0 });
    expect((await turn(FIXTURE_TRIP.id, "new-map", true)).status).toBe(200);
    const audit = await h.db.prepare("SELECT action FROM admin_changes WHERE trip_id=?").bind(FIXTURE_TRIP.id).all<{ action: string }>();
    expect(audit.results.map((r) => r.action)).toEqual(["switch_on"]);
    // Nothing changed (already on, then already off twice): nothing is recorded.
    await turn(FIXTURE_TRIP.id, "new-map", true);
    await turn(FIXTURE_TRIP.id, "new-map", false);
    await turn(FIXTURE_TRIP.id, "new-map", false);
    const after = await h.db.prepare("SELECT action FROM admin_changes WHERE trip_id=? ORDER BY at").bind(FIXTURE_TRIP.id).all<{ action: string }>();
    expect(after.results.map((r) => r.action)).toEqual(["switch_on", "switch_off"]);
  });

  it("no row outlives its trip: none can be written for a trip that is gone, and deleting a trip takes its rows", async () => {
    const insert = (id: string) => h.db.prepare("INSERT INTO trip_switches (trip_id,name,turned_on_at,turned_on_by) VALUES (?,?,?,?)").bind(id, "new-map", "2026-12-09T00:00:00.000Z", "x").run();
    await expect(insert("no-such-trip")).rejects.toThrow();
    await insert(OTHER.id);
    await h.db.prepare("DELETE FROM trips WHERE id=?").bind(OTHER.id).run();
    expect(await h.db.prepare("SELECT COUNT(*) AS n FROM trip_switches").first<{ n: number }>()).toEqual({ n: 0 });
    await h.addTrip(OTHER.id, OTHER.host, { ...readTripSettings(), name: "Other Trip" });
    expect(await me(OTHER.host)).toEqual({ "new-map": false, "out-already": true });
  });

  it("are all on in the local preview", async () => {
    h.env.DEV_PANEL = "1";
    expect(await me()).toEqual({ "new-map": true, "out-already": true });
  });

  it("leave /api/me working when the early switches cannot be read: the release still counts", async () => {
    h.failD1(/FROM trip_switches/);
    const r = await h.call("GET", "/api/me", undefined, { as: MEMBER });
    expect(r.status).toBe(200);
    expect((r.json as Me).switches).toEqual({ "new-map": false, "out-already": true });
  });
});
