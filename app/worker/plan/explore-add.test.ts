/**
 * A traveler adds an Explore option by hand (the quick add on the Explore pages): it is a new row in the plan's draft through the
 * ordinary item route, and what is new about it is only that the routine is woken to find its photo.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readPlanFolder } from "../../scripts/plan-folder";
import { FIXTURE_ROOT } from "../../scripts/content-root";
import type { PlanSource } from "../../src/shared/plan/source";
import { createHarness, type Harness } from "../test-harness";

let h: Harness;
const fixture: PlanSource = readPlanFolder(FIXTURE_ROOT);
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const MUM = { as: "mum@example.com" };
const STRANGER = { as: "stranger@example.com" };
const TRIAGE = { triage: true };

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(() => h.dispose());
beforeEach(async () => {
  await h.reset();
  for (const o of (await h.files.list({ prefix: "trips/" })).objects) await h.files.delete(o.key);
  const seeded = await h.call("PUT", "/api/plan/source", fixture, ALEX);
  expect(seeded.status, seeded.text).toBe(200);
});

const city = fixture.items.destinations.rows[0].id.replace(/^dest-/, "");
const restaurantRow = (over: Record<string, string> = {}) => ({
  id: "corner-noodles",
  status: "suggested",
  city,
  name_en: "Corner Noodles",
  tier: "local",
  lat: "41.4037",
  lng: "2.1745",
  suggested_by: "",
  source_type: "idea",
  source_url: "https://maps.app.goo.gl/abc",
  ...over,
});
const dirty = async () => (await h.tripDb.prepare("SELECT value FROM meta WHERE key='triage_dirty_at'").first<{ value: string }>())?.value ?? null;
const clearDirty = () => h.tripDb.prepare("DELETE FROM meta WHERE key IN ('triage_dirty_at','triage_synced_through')").run();

describe("a new Explore option added by a person", () => {
  it("is stored in the draft with its coordinates and wakes the routine", async () => {
    await clearDirty();
    const r = await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow({ suggested_by: h.id("Blair") }) }, BLAIR);
    expect(r.status, r.text).toBe(201);
    const stored = await h.tripDb.prepare("SELECT data FROM plan_items WHERE id=?").bind("corner-noodles").first<{ data: string }>();
    expect(JSON.parse(stored!.data)).toMatchObject({ lat: "41.4037", lng: "2.1745", status: "suggested" });
    expect(await dirty()).not.toBeNull();
  });

  it("wakes it for a shop and an experience, not for a hotel (a hotel shows no photo)", async () => {
    await clearDirty();
    const hotel = await h.call("PUT", "/api/plan/items/new-inn", { kind: "hotel", data: { id: "new-inn", status: "suggested", city: "Somewhere", name_en: "New Inn", suggested_by: h.id("Blair") } }, BLAIR);
    expect(hotel.status, hotel.text).toBe(201);
    expect(await dirty()).toBeNull();
    const shop = await h.call("PUT", "/api/plan/items/new-market", { kind: "shop", data: { id: "new-market", status: "suggested", city, name_en: "New Market", kind: "market", suggested_by: h.id("Blair") } }, BLAIR);
    expect(shop.status, shop.text).toBe(201);
    expect(await dirty()).not.toBeNull();
    await clearDirty();
    const exp = await h.call("PUT", "/api/plan/items/new-walk", { kind: "experience", data: { id: "new-walk", status: "suggested", city, name_en: "New Walk", kind: "activity", suggested_by: h.id("Blair") } }, BLAIR);
    expect(exp.status, exp.text).toBe(201);
    expect(await dirty()).not.toBeNull();
  });

  it("does not wake it again for a change to a row that exists, or for the routine's own writes", async () => {
    await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow({ suggested_by: h.id("Blair") }) }, BLAIR);
    await clearDirty();
    const edit = await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow({ suggested_by: h.id("Blair"), name_en: "Corner Noodle Bar" }) }, BLAIR);
    expect(edit.status).toBe(200);
    expect((await h.call("PUT", "/api/triage/plan/items/triage-made", { kind: "restaurant", data: restaurantRow({ id: "triage-made", name_en: "By Robotita", suggested_by: "triage" }) }, TRIAGE)).status).toBe(201);
    expect(await dirty()).toBeNull();
  });

  it("is refused for a follower and for a person who is not on this trip, and a bad row is refused with its problems", async () => {
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow() }, MUM)).status).toBe(403);
    expect((await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow() }, STRANGER)).status).toBe(403);
    expect(await h.tripDb.prepare("SELECT id FROM plan_items WHERE id='corner-noodles'").first()).toBeNull();
    const bad = await h.call("PUT", "/api/plan/items/corner-noodles", { kind: "restaurant", data: restaurantRow({ lat: "123" }) }, BLAIR);
    expect(bad.status).toBe(400);
    expect(bad.json.problems.join(" ")).toContain("lat");
  });
});
