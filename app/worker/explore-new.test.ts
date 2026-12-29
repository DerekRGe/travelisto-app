/**
 * What is new in Explore for one person (decided 2026-12-10, worker/explore-new.ts): the options the routine found lately, and which
 * of them each person has seen. Seen is the person's, kept by the Worker for each option, and is never taken back.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DISCOVER_NEW_DAYS } from "../src/shared/discovery";
import { EXPLORE_SEEN_MAX, newForMe } from "../src/shared/explore-new";
import { createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = { as: "alex@example.com" }; // owner
const BLAIR = { as: "blair@example.com" }; // traveler
const MUM = { as: "mum@example.com" }; // follower
const NOW = "2026-12-03T12:00:00.000Z";
const MON = "2026-11-30T09:00:00.000Z";
const WED = "2026-12-02T09:00:00.000Z";
const DAY = 24 * 3_600_000;

beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
const find = (id: string, kind: string, at: string) =>
  h.tripDb.prepare("INSERT INTO discovery_items (item_id, run_id, kind, source_url, page_url, found_at) VALUES (?,?,?,?,?,?)").bind(id, "run-1", kind, "https://guide.example.org", `https://guide.example.org/${id}`, at).run();
beforeEach(async () => {
  await h.reset();
  await h.tripDb.prepare("DELETE FROM discovery_items").run();
  await h.tripDb.prepare("DELETE FROM user_seen WHERE what LIKE 'explore:%'").run();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  await find("corner-noodles", "restaurant", WED);
  await find("quay-bakery", "restaurant", MON);
  await find("harbour-lights", "experience", MON);
  await find("long-ago", "shop", new Date(Date.parse(NOW) - (DISCOVER_NEW_DAYS + 1) * DAY).toISOString());
});
afterEach(() => {
  vi.useRealTimers();
});

const news = async (who = BLAIR) => (await h.call("GET", "/api/trip/explore/new", undefined, who)).json;
const seen = (body: unknown, who = BLAIR) => h.call("PUT", "/api/trip/explore/seen", body, who);
const marks = async () => (await h.tripDb.prepare("SELECT user_id, what, seen_at FROM user_seen WHERE what LIKE 'explore:%' ORDER BY what").all()).results;
const everything = { inPlan: () => true, reacted: () => false };
const now = Date.parse(NOW);

describe("/api/trip/explore", () => {
  it("lists what was found lately, newest first, and nothing seen for someone who has seen none", async () => {
    expect(await news()).toEqual({
      found: [
        { id: "corner-noodles", kind: "restaurant", at: WED },
        { id: "harbour-lights", kind: "experience", at: MON },
        { id: "quay-bakery", kind: "restaurant", at: MON },
      ],
      seen: [],
    });
    // An owner is a traveler too.
    expect((await news(ALEX)).found).toHaveLength(3);
  });

  it("seen is one person's, for one option: the others in its list stay new for them, and all of it stays new for everyone else", async () => {
    const r = await seen({ ids: ["corner-noodles"] });
    expect(r.status, r.text).toBe(200);
    expect(r.json.seen).toEqual(["corner-noodles"]);
    const blair = newForMe(await news(BLAIR), everything, now);
    // The option that was on screen is cleared; the one behind a filter in the same list is not.
    expect(blair.restaurant.map((f) => f.id)).toEqual(["quay-bakery"]);
    expect(blair.experience.map((f) => f.id)).toEqual(["harbour-lights"]);
    expect(newForMe(await news(ALEX), everything, now).restaurant.map((f) => f.id)).toEqual(["corner-noodles", "quay-bakery"]);
    // Kept by account id, under the option's id, at the Worker's own time.
    expect(await marks()).toEqual([{ user_id: h.id("Blair"), what: "explore:item:corner-noodles", seen_at: NOW }]);
  });

  it("saying it again changes nothing, several go in one request, and an id that is not a recent find is ignored", async () => {
    await seen({ ids: ["corner-noodles"] });
    vi.setSystemTime(new Date(Date.parse(NOW) + 60_000));
    const r = await seen({ ids: ["corner-noodles", "harbour-lights", "harbour-lights", "lx-fish-grill", "long-ago", "no-such-option"] });
    expect(r.status, r.text).toBe(200);
    expect([...r.json.seen].sort()).toEqual(["corner-noodles", "harbour-lights"]);
    expect(await marks()).toEqual([
      { user_id: h.id("Blair"), what: "explore:item:corner-noodles", seen_at: NOW }, // the first time stands
      { user_id: h.id("Blair"), what: "explore:item:harbour-lights", seen_at: new Date(Date.parse(NOW) + 60_000).toISOString() },
    ]);
    // An option found later is new, whatever was seen before it.
    await find("tea-room", "restaurant", NOW);
    expect(newForMe(await news(), everything, now).restaurant.map((f) => f.id)).toEqual(["tea-room", "quay-bakery"]);
  });

  it("drops a person's marks of options that are no longer news, so their rows stay few", async () => {
    await seen({ ids: ["corner-noodles", "quay-bakery"] });
    // Two weeks on, Monday's find is no longer news; Wednesday's still is for one more day.
    vi.setSystemTime(new Date(Date.parse(MON) + DISCOVER_NEW_DAYS * DAY + 60_000));
    await find("tea-room", "restaurant", new Date().toISOString());
    expect((await seen({ ids: ["tea-room"] })).status).toBe(200);
    expect((await marks()).map((m) => (m as { what: string }).what)).toEqual(["explore:item:corner-noodles", "explore:item:tea-room"]);
  });

  it("refuses a body that names no option, too many, or anything else, and a follower", async () => {
    expect((await seen({ ids: [] })).status).toBe(400);
    expect((await seen({ ids: Array.from({ length: EXPLORE_SEEN_MAX + 1 }, (_, i) => `x-${i}`) })).status).toBe(400);
    expect((await seen({ kind: "restaurant", at: WED })).status).toBe(400); // a whole list is not something to have seen
    expect((await seen({ ids: ["corner-noodles"], user: "someone-else" })).status).toBe(400);
    expect((await h.call("GET", "/api/trip/explore/new", undefined, MUM)).status).toBe(403);
    expect((await seen({ ids: ["corner-noodles"] }, MUM)).status).toBe(403);
    expect(await marks()).toEqual([]);
  });
});
