/**
 * The admin section's trip routes (roadmap U.5a), through the real Worker in the Node harness. A platform admin changes a trip's settings
 * and look through the same checked write the owner's routes use, each change is recorded with who made it, a rename leaves the
 * booking address as it was, and THE ISOLATION RULE holds before and after: a platform admin who is not a member of the trip gets 403
 * from its plan, bookings, journal and file routes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createHarness, FIXTURE_TRIP, type Harness } from "./test-harness";

let h: Harness;
const PORTAL = "portal.test";
const SOLO = { id: "solo-trip", host: "solo.test" };
const ADMIN = "alex@example.com"; // platform admin; not a member of SOLO
const OWNER = "blair@example.com"; // SOLO's only owner

beforeAll(async () => {
  h = await createHarness();
  await h.addTrip(SOLO.id, SOLO.host, { ...readTripSettings(), name: "Solo Trip" }, undefined, { members: false });
}, 60_000);
afterAll(() => h?.dispose());
beforeEach(async () => {
  await h.reset();
  h.env.PORTAL_HOST = PORTAL;
  h.env.BOOKINGS_EMAIL = "bookings@mail.example.test";
  await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES (?,?,?,?,?)").bind(SOLO.id, h.id("Blair"), "owner", "Blair", "2026-01-01T00:00:00.000Z").run();
  // Back to its first settings: a test below renames it.
  await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, { name: "Solo Trip", shortName: readTripSettings().shortName }, { as: ADMIN, host: PORTAL });
  await h.db.prepare("DELETE FROM admin_changes").run();
});

/** One request of each kind of trip content: plan, bookings, journal, files. Each must be refused to someone who is not a member. */
const CONTENT_ROUTES: [string, string, unknown?][] = [
  ["GET", "/api/plan/draft"],
  ["GET", "/api/plan/versions"],
  ["GET", "/api/plan/changes"],
  ["POST", "/api/plan/publish", {}],
  ["GET", "/api/plan/private"],
  ["GET", "/api/state"], // bookings, spends and the rest of the people layer
  ["POST", "/api/bookings", { title: "x" }],
  ["PATCH", "/api/bookings/b-1", { title: "x" }],
  ["GET", "/api/journal"],
  ["POST", "/api/journal", { text: "x" }],
  ["GET", "/api/journal/photos/p-1"],
  ["GET", "/api/attachments/a-1"],
  ["POST", "/api/attachments", {}],
  ["GET", "/api/img/x.jpg"],
  ["GET", "/content/content.json"],
];

async function refusedEverywhere(host: string, as: string) {
  for (const [m, p, b] of CONTENT_ROUTES) {
    const r = await h.call(m, p, b, { as, host });
    expect(r.status, `${m} ${p}`).toBe(403);
  }
}

describe("a platform admin and a trip's settings", () => {
  it("changes the settings of a trip it is not a member of, logged with who, and is still refused the trip's content (the isolation rule)", async () => {
    await refusedEverywhere(SOLO.host, ADMIN);
    const bookingBefore = await h.bookingAddress(SOLO.id);
    expect(bookingBefore).toMatch(/^bookings\+solo-[a-z0-9]{6}@/);

    const r = await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, { name: "Renamed Trip", dates: { start: "2027-02-22", end: "2027-03-02" }, timeZone: "Europe/Paris", currency: { code: "EUR", symbol: "€" }, languages: ["en"] }, { as: ADMIN, host: PORTAL });
    expect(r.status, r.text).toBe(200);
    expect(r.json.settings).toEqual({ name: "Renamed Trip", shortName: readTripSettings().shortName, dates: { start: "2027-02-22", end: "2027-03-02" }, timeZone: "Europe/Paris", currency: { code: "EUR", symbol: "€" }, languages: ["en"] });
    // The trip's own address serves the new settings to its members.
    const owner = await h.call("GET", "/api/trip/settings", undefined, { as: OWNER, host: SOLO.host });
    expect(owner.json.name).toBe("Renamed Trip");
    expect(owner.json.money.localCurrency).toBe("EUR");
    expect(owner.json.dates.windowStart <= "2027-02-22" && owner.json.dates.windowEnd >= "2027-03-02").toBe(true);
    // Recorded with who made it, and which settings: never a value.
    const rows = (await h.db.prepare("SELECT actor, action, trip_id, fields FROM admin_changes").all<{ actor: string; action: string; trip_id: string; fields: string }>()).results;
    expect(rows).toEqual([{ actor: h.id("Alex"), action: "trip_settings", trip_id: SOLO.id, fields: JSON.stringify(["name", "dates", "timeZone", "currency", "languages"]) }]);
    expect(rows[0].fields).not.toContain("Renamed");
    // A rename does not change a booking address already given out.
    expect(await h.bookingAddress(SOLO.id)).toBe(bookingBefore);

    await refusedEverywhere(SOLO.host, ADMIN);
  });

  it("refuses a change that fails the settings schema, names the field, and writes nothing", async () => {
    for (const body of [{ dates: { start: "2027-03-02", end: "2027-02-22" } }, { timeZone: "Mars/Olympus" }, { name: "" }, { languages: ["en", "en"] }, { nothing: 1 }, {}]) {
      const r = await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, body, { as: ADMIN, host: PORTAL });
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    const bad = await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, { timeZone: "Mars/Olympus" }, { as: ADMIN, host: PORTAL });
    expect(Object.keys(bad.json.fields)).toEqual(["timeZone"]);
    expect((await h.call("GET", `/api/admin/trips/${SOLO.id}`, undefined, { as: ADMIN, host: PORTAL })).json.settings.name).toBe("Solo Trip");
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM admin_changes").first<{ n: number }>())?.n).toBe(0);
  });

  it("gives a trip a look of the gallery by its id", async () => {
    const looks = (await h.call("GET", "/api/admin/themes", undefined, { as: ADMIN, host: PORTAL })).json.looks as { id: string }[];
    const r = await h.call("PUT", `/api/admin/trips/${SOLO.id}/theme`, { themeId: looks[0].id }, { as: ADMIN, host: PORTAL });
    expect(r.status, r.text).toBe(200);
    expect(r.json.theme_id).toBe(looks[0].id);
    expect((await h.call("PUT", `/api/admin/trips/${SOLO.id}/theme`, { themeId: "no-such-look" }, { as: ADMIN, host: PORTAL })).status).toBe(404);
    expect((await h.db.prepare("SELECT action FROM admin_changes").all<{ action: string }>()).results.map((x) => x.action)).toEqual(["trip_theme"]);
  });

  it("is closed to everyone but a platform admin, and an unknown trip is a 404", async () => {
    for (const as of [OWNER, "casey@example.com", "stranger@example.com"]) {
      expect((await h.call("GET", `/api/admin/trips/${SOLO.id}`, undefined, { as, host: PORTAL })).status).toBe(403);
      expect((await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, { name: "Mine" }, { as, host: PORTAL })).status).toBe(403);
    }
    expect((await h.call("GET", "/api/admin/trips/no-such-trip", undefined, { as: ADMIN, host: PORTAL })).status).toBe(404);
  });

  it("shows a trip's members and the changes made to it, but nothing of its content", async () => {
    await h.call("PATCH", `/api/admin/trips/${SOLO.id}/settings`, { shortName: "Solo" }, { as: ADMIN, host: PORTAL });
    const r = await h.call("GET", `/api/admin/trips/${SOLO.id}`, undefined, { as: ADMIN, host: PORTAL });
    expect(r.json.members).toEqual([{ user_id: h.id("Blair"), name: "Blair", role: "owner" }]);
    expect(r.json.changes).toEqual([expect.objectContaining({ action: "trip_settings", fields: ["shortName"] })]);
    expect(Object.keys(r.json).sort()).toEqual(["address_note", "archive_after_days", "archive_default_days", "archive_due", "archived_at", "changes", "deletion", "hostname", "id", "life", "look", "members", "settings", "status", "switches", "theme_id", "url"]);
    expect(h.tripDbsTouched()).not.toContain(SOLO.id); // the trip's own database was never opened for any of this
  });
});

describe("the owner's own route takes the same checked path", () => {
  it("lets an owner change the trip's settings, and refuses a traveler and a bad value", async () => {
    const r = await h.call("PATCH", "/api/trip/settings", { shortName: "Fixture" }, { as: ADMIN });
    expect(r.status, r.text).toBe(200);
    expect(r.json.shortName).toBe("Fixture");
    expect((await h.call("PATCH", "/api/trip/settings", { shortName: "Nope" }, { as: "casey@example.com" })).status).toBe(403);
    expect((await h.call("PATCH", "/api/trip/settings", { dates: { start: "2027-02-13", end: "2027-02-03" } }, { as: ADMIN })).status).toBe(400);
    // The owner's change is the trip's own, not an admin change.
    expect((await h.db.prepare("SELECT COUNT(*) AS n FROM admin_changes").first<{ n: number }>())?.n).toBe(0);
    await h.call("PATCH", "/api/trip/settings", { shortName: readTripSettings().shortName }, { as: ADMIN, host: FIXTURE_TRIP.hostname });
  });
});
