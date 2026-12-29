/** Issue 73: a traveler's unavailable hours. Ownership, validation, idempotent retry, who can read them, and that the plan is untouched. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readTripSettings } from "../scripts/content-root";
import { createHarness, FIXTURE_TRIP, type Harness, personId } from "./test-harness";
import { clearTripCache } from "./trips";

let h: Harness;
const ALEX = { as: "alex@example.com" };
const BLAIR = { as: "blair@example.com" };
const CASEY = { as: "casey@example.com" };
const FOLLOWER = { as: "mum@example.com" };
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
});

const key = (k: string) => ({ "x-idempotency-key": k });
const block = (over: Record<string, unknown> = {}) => ({ date: "2027-02-11", start: "09:00", end: "17:00", reason: "Work", ...over });
const add = (over: Record<string, unknown> = {}, who: { as: string } = BLAIR, k?: string) => h.call("POST", "/api/availability", block(over), { ...who, ...(k ? { headers: key(k) } : {}) });
const count = async () => (await h.tripDb.prepare("SELECT COUNT(*) AS n FROM availability").first<{ n: number }>())!.n;
const planVersion = async () => (await h.tripDb.prepare("SELECT COALESCE(MAX(version),0) AS v FROM plan_versions").first<{ v: number }>())!.v;

describe("a traveler's own blocks", () => {
  it("are added on an empty day and a future day, edited and deleted", async () => {
    const made = await add({ date: "2027-02-09", start: "13:30", end: "15:00", reason: "Concert" });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ user: "Blair", date: "2027-02-09", start: "13:30", end: "15:00", reason: "Concert" });
    expect(made.json.user_id).toBeTruthy();
    // Several on one day are fine.
    expect((await add({ date: "2027-02-09", start: "18:00", end: "19:00", reason: "" })).status).toBe(201);
    const changed = await h.call("PATCH", `/api/availability/${made.json.id}`, { end: "16:00", reason: "Concert, then dinner" }, BLAIR);
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ id: made.json.id, start: "13:30", end: "16:00", reason: "Concert, then dinner" });
    expect((await h.call("DELETE", `/api/availability/${made.json.id}`, undefined, BLAIR)).status).toBe(200);
    expect(await count()).toBe(1);
  });

  it("are read by another traveler after a refresh, and the published plan does not change", async () => {
    const before = await planVersion();
    const published = (await h.call("GET", "/api/state", undefined, CASEY)).json.plan_published_at;
    await add({ reason: "Work" });
    const state = (await h.call("GET", "/api/state", undefined, CASEY)).json;
    expect(state.availability).toHaveLength(1);
    expect(state.availability[0]).toMatchObject({ user: "Blair", date: "2027-02-11", start: "09:00", end: "17:00", reason: "Work" });
    expect(state.plan_published_at).toEqual(published);
    expect(await planVersion()).toBe(before);
  });

  it("an offline retry with the same key makes one block", async () => {
    const first = await add({}, BLAIR, "w-avail-retry-1");
    const again = await add({}, BLAIR, "w-avail-retry-1");
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.json.id).toBe(first.json.id);
    expect(await count()).toBe(1);
    // The same key for another request is refused, not replayed.
    expect((await add({ start: "10:00" }, BLAIR, "w-avail-retry-1")).status).toBe(409);
  });
});

describe("refusals", () => {
  it("bad times, a start that is not before the end, and days outside the trip", async () => {
    for (const bad of [{ start: "17:00", end: "09:00" }, { start: "09:00", end: "09:00" }, { start: "9am" }, { end: "24:00" }, { start: "09:60" }, { date: "2027-02-30" }, { date: "2026-01-01" }, { date: "2031-01-01" }, { reason: "x".repeat(81) }]) {
      expect((await add(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    // An unknown field is refused rather than ignored; a traveler naming someone else is refused (an owner's right only).
    expect((await add({ who: "someone" })).status).toBe(400);
    expect((await add({ user_id: personId("Alex") })).status).toBe(403);
    expect(await count()).toBe(0);
    const ok = await add();
    expect((await h.call("PATCH", `/api/availability/${ok.json.id}`, { start: "18:00" }, BLAIR)).status).toBe(400);
    expect((await h.call("PATCH", `/api/availability/${ok.json.id}`, { date: "2031-01-01" }, BLAIR)).status).toBe(400);
    expect((await h.call("PATCH", `/api/availability/${ok.json.id}`, {}, BLAIR)).status).toBe(400);
  });

  it("someone else's block cannot be changed or deleted, and the owner is the session's, not the body's", async () => {
    const mine = await add({ reason: "Work" });
    expect((await h.call("PATCH", `/api/availability/${mine.json.id}`, { reason: "Taken over" }, CASEY)).status).toBe(403);
    expect((await h.call("DELETE", `/api/availability/${mine.json.id}`, undefined, CASEY)).status).toBe(403);
    expect((await h.call("DELETE", "/api/availability/av-doesnotexist", undefined, CASEY)).status).toBe(404);
    const row = await h.tripDb.prepare("SELECT user_id, reason FROM availability WHERE id=?").bind(mine.json.id).first<{ user_id: string; reason: string }>();
    expect(row?.reason).toBe("Work");
    expect(row?.user_id).toBe(mine.json.user_id);
    const theirs = await add({}, CASEY);
    expect(theirs.json.user).toBe("Casey");
    expect(theirs.json.user_id).not.toBe(mine.json.user_id);
  });
});

describe("who can read or write them", () => {
  it("a follower can neither write nor read them", async () => {
    expect((await add({}, FOLLOWER)).status).toBe(403);
    const mine = await add({ reason: "Private appointment" });
    expect((await h.call("PATCH", `/api/availability/${mine.json.id}`, { reason: "x" }, FOLLOWER)).status).toBe(403);
    expect((await h.call("DELETE", `/api/availability/${mine.json.id}`, undefined, FOLLOWER)).status).toBe(403);
    const state = await h.call("GET", "/api/state", undefined, FOLLOWER);
    expect(state.status).toBe(403);
    expect(state.text).not.toContain("Private appointment");
    for (const path of ["/api/presence", "/api/me", "/api/family"]) expect((await h.call("GET", path, undefined, FOLLOWER)).text, path).not.toContain("Private appointment");
  });
});

describe("an owner enters hours for another traveler (decided 2026-12-09)", () => {
  it("an owner adds, changes and removes a traveler's block, which records who entered it", async () => {
    const made = await add({ user_id: personId("Blair"), reason: "Work" }, ALEX);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ user_id: personId("Blair"), user: "Blair", entered_by: personId("Alex"), entered_by_name: "Alex" });
    const row = await h.tripDb.prepare("SELECT user_id, entered_by_id FROM availability WHERE id=?").bind(made.json.id).first<{ user_id: string; entered_by_id: string }>();
    expect(row).toEqual({ user_id: personId("Blair"), entered_by_id: personId("Alex") });
    // Everyone reads who entered it.
    const seen = (await h.call("GET", "/api/state", undefined, CASEY)).json.availability[0];
    expect(seen).toMatchObject({ user: "Blair", entered_by_name: "Alex" });
    // The owner changes and removes it; the person it belongs to still can too.
    expect((await h.call("PATCH", `/api/availability/${made.json.id}`, { end: "16:00" }, ALEX)).status).toBe(200);
    expect((await h.call("PATCH", `/api/availability/${made.json.id}`, { end: "15:00" }, BLAIR)).status).toBe(200);
    expect((await h.call("DELETE", `/api/availability/${made.json.id}`, undefined, ALEX)).status).toBe(200);
    // Their own block carries no "entered by".
    const own = await add({}, ALEX);
    expect(own.json.user).toBe("Alex");
    expect(own.json.entered_by).toBeUndefined();
  });

  it("a traveler naming someone else, an id not on this trip's roster and a follower's id are refused", async () => {
    expect((await add({ user_id: personId("Casey") }, BLAIR)).status).toBe(403);
    expect((await add({ user_id: "not-an-account" }, ALEX)).status).toBe(400);
    // A follower is on the trip but has no hours to mark.
    expect((await add({ user_id: personId("Mum") }, ALEX)).status).toBe(400);
    // A traveler cannot change or delete someone else's block, even one an owner entered.
    const made = await add({ user_id: personId("Casey") }, ALEX);
    expect((await h.call("PATCH", `/api/availability/${made.json.id}`, { end: "12:00" }, BLAIR)).status).toBe(403);
    expect((await h.call("DELETE", `/api/availability/${made.json.id}`, undefined, BLAIR)).status).toBe(403);
    expect(await count()).toBe(1);
  });

  it("a member of another trip is not on this roster, so an owner cannot name them", async () => {
    await h.addTrip("other-trip", "other.test", { ...readTripSettings(), name: "Other Trip" }, undefined, { members: false });
    await h.db.prepare("INSERT INTO \"user\" (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('acct-elsewhere','Elsewhere','elsewhere@example.com',1,'t','t')").run();
    await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES ('other-trip','acct-elsewhere','traveler','Elsewhere','t')").run();
    expect((await add({ user_id: "acct-elsewhere" }, ALEX)).status).toBe(400);
    expect(await count()).toBe(0);
  });

  it("a retry with the same key makes one block, for someone else too", async () => {
    const first = await add({ user_id: personId("Blair") }, ALEX, "w-avail-owner-1");
    const again = await add({ user_id: personId("Blair") }, ALEX, "w-avail-owner-1");
    expect(first.status).toBe(201);
    expect(again.json.id).toBe(first.json.id);
    expect(await count()).toBe(1);
  });
});

describe("a trip with unavailable hours turned off", () => {
  const setHours = async (on: boolean) => {
    const r = await h.call("PATCH", "/api/trip/settings", { unavailableHours: on }, ALEX);
    expect(r.status).toBe(200);
    clearTripCache();
    return r.json;
  };
  afterEach(async () => {
    await h.db.prepare("UPDATE trips SET settings=? WHERE id=?").bind(JSON.stringify(readTripSettings()), FIXTURE_TRIP.id).run();
    clearTripCache();
  });

  it("refuses every write with words that say why, carries none in the state, and keeps the stored hours", async () => {
    const kept = await add({ reason: "Work" });
    expect(kept.status).toBe(201);
    const settings = await setHours(false);
    expect(settings.unavailableHours).toBeUndefined();
    const refused = await add({ start: "18:00", end: "19:00" });
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: "hours_off" });
    expect(refused.json.error).toMatch(/turned off/);
    expect((await h.call("PATCH", `/api/availability/${kept.json.id}`, { end: "12:00" }, BLAIR)).status).toBe(403);
    expect((await h.call("DELETE", `/api/availability/${kept.json.id}`, undefined, BLAIR)).status).toBe(403);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).json.availability ?? []).toEqual([]);
    // Kept, not deleted: turned on again, the block is back as it was.
    expect(await count()).toBe(1);
    expect((await setHours(true)).unavailableHours).toBe(true);
    expect((await h.call("GET", "/api/state", undefined, CASEY)).json.availability).toHaveLength(1);
  });

  it("only an owner turns them on or off", async () => {
    expect((await h.call("PATCH", "/api/trip/settings", { unavailableHours: false }, BLAIR)).status).toBe(403);
    expect((await h.call("PATCH", "/api/trip/settings", { unavailableHours: "yes" }, ALEX)).status).toBe(400);
  });
});
