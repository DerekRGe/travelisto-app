import { describe, expect, it } from "vitest";
import type { FamilyPresence, JournalPost } from "@/shared/api";
import { buildRecapDays, coverPhoto, daysWithoutPosts, legKm, photosInOrder, recapDay, sharedPosts, spreadPhotos, tripChapters, tripNumbers, type RecapDayInput } from "./recap";

const stop = (key: string, title: string, extra: Partial<RecapDayInput["stops"][number]> = {}) => ({ key: `2026-11-09~${key}`, title, ...extra });
const day: RecapDayInput = {
  date: "2026-11-09",
  city: "lisbon",
  title: "Old Wall",
  stops: [stop("wall", "Old Wall", { ref: "wall", kind: "sight" }), stop("duck", "Duck dinner", { ref: "duck", kind: "food" }), stop("show", "Acrobats", { ref: "show", kind: "show" }), stop("fly", "Flight", { ref: "fly", kind: "transport" }), stop("temple", "Temple", { ref: "temple", kind: "sight" }), stop("n5", "Free evening")],
};
const day2: RecapDayInput = { date: "2026-11-10", city: "lagos", title: "Lagos", stops: [{ key: "2026-11-10~walls", title: "City walls", ref: "walls", kind: "sight" }] };
const presence: FamilyPresence = {
  checkins: [{ id: "c1", at: "2026-11-09T10:30:00Z", date: "2026-11-09", stop_key: "2026-11-09~duck", note: "Best duck", travelers: ["Alex"] }, { id: "c2", at: "2026-11-09T12:00:00Z", date: "2026-11-09", stop_key: null, note: "At the station", travelers: [] }],
  outcomes: [{ stop_key: "2026-11-09~wall", outcome: "done", at: "2026-11-09T05:00:00Z" }, { stop_key: "2026-11-09~show", outcome: "skipped", at: "2026-11-09T11:00:00Z" }],
};
const post = (id: string, over: Partial<JournalPost> = {}): JournalPost =>
  ({ id, author: "Blair", trip_date: "2026-11-09", kind: null, items: [], item: null, body: "x", travelers_only: false, created_at: "2026-11-09T09:00:00Z", mine: false, photos: [], ...over }) as JournalPost;

describe("buildRecapDays: what actually happened", () => {
  it("lists Went and checked-in stops in the day's order, and the rest only as planned", () => {
    const [d] = buildRecapDays([day], presence, []);
    expect(d.happened.map((h) => [h.stop.title, h.how])).toEqual([["Old Wall", "went"], ["Duck dinner", "checkin"]]);
    expect(d.happened[1].note).toBe("Best duck");
    // Skipped is left out entirely, a flight is logistics, and an unmarked sight is only the plan.
    expect(d.planned.map((s) => s.title)).toEqual(["Temple", "Free evening"]);
  });
  it("keeps check-ins that name no stop on their own", () => {
    const [d] = buildRecapDays([day], presence, []);
    expect(d.checkIns.map((c) => c.note)).toEqual(["At the station"]);
  });
  it("counts a stop a post that day is about, and puts the post on it", () => {
    const p = post("p1", { items: [{ id: "temple", kind: "experience", name: "Temple" }], photos: ["ph1"] });
    const [d] = buildRecapDays([day], presence, [p, post("p2", { trip_date: "2026-11-10" })]);
    expect(d.happened.map((h) => h.stop.title)).toContain("Temple");
    expect(d.happened.find((h) => h.stop.title === "Temple")?.posts.map((x) => x.id)).toEqual(["p1"]);
    expect(d.posts).toEqual([]);
    expect(d.photos.map((x) => x.id)).toEqual(["ph1"]);
  });
  it("a Skipped mark wins over a post", () => {
    const p = post("p1", { items: [{ id: "show", kind: "experience", name: "Acrobats" }] });
    const [d] = buildRecapDays([day], presence, [p]);
    expect(d.happened.map((h) => h.stop.title)).not.toContain("Acrobats");
    expect(d.posts.map((x) => x.id)).toEqual(["p1"]);
  });
  it("a day nobody wrote about has no posts and no photos", () => {
    const [, d2] = buildRecapDays([day, day2], presence, [post("p1")]);
    expect(d2.posts).toEqual([]);
    expect(d2.photos).toEqual([]);
    expect(d2.planned.map((s) => s.title)).toEqual(["City walls"]);
  });
  it("without any presence, every sight is just planned", () => {
    const [d] = buildRecapDays([day], undefined, []);
    expect(d.happened).toEqual([]);
    expect(d.planned).toHaveLength(5);
  });
  it("recapDay keys stops by their ref, as presence marks do", () => {
    const r = recapDay({ date: "2026-11-09", city: "lisbon", title: "x", stops: [{ title: "Wall", ref: "wall" }, { title: "Lunch" }] });
    expect(r.stops.map((s) => s.key)).toEqual(["2026-11-09~wall", "2026-11-09~n1"]);
  });
});

describe("tripNumbers", () => {
  it("counts days, cities (not transit), stops went and skipped, photos and posts", () => {
    const posts = [post("p1", { photos: ["a", "b"] }), post("p2", { trip_date: "2026-11-10", photos: ["c"] }), post("p3", { trip_date: "2026-12-25", photos: ["z"] })];
    const n = tripNumbers([day, day2, { ...day2, date: "2026-11-11", city: "transit", stops: [] }], presence, posts);
    expect(n).toMatchObject({ days: 3, cities: 2, went: 2, skipped: 1, photos: 3, posts: 2, km: null });
  });
  it("measures only the legs taken inside Portugal", () => {
    const km = legKm([
      { status: "chosen", from_lat: 39.9, from_lng: 116.4, to_lat: 34.3, to_lng: 108.9 },
      { status: "chosen", from_lat: -37.8, from_lng: 144.9, to_lat: 39.9, to_lng: 116.4 },
      { status: "suggested", from_lat: 39.9, from_lng: 116.4, to_lat: 31.2, to_lng: 121.5 },
    ]);
    expect(km).toBeGreaterThan(900);
    expect(km).toBeLessThan(1100);
    expect(legKm([])).toBeNull();
  });
});

describe("daysWithoutPosts", () => {
  const days = [{ date: "2026-11-16" }, { date: "2026-11-17" }, { date: "2026-11-18" }, { date: "2026-11-19" }];
  it("lists days with no post, in order", () => {
    expect(daysWithoutPosts(days, [{ trip_date: "2026-11-17" }])).toEqual(["2026-11-16", "2026-11-18", "2026-11-19"]);
  });
  it("ignores days after the end of the trip, and is empty when every day has a post", () => {
    expect(daysWithoutPosts(days, [], "2026-11-17")).toEqual(["2026-11-16", "2026-11-17"]);
    expect(daysWithoutPosts(days, days.map((d) => ({ trip_date: d.date })))).toEqual([]);
  });
});

describe("sharedPosts", () => {
  it("leaves out travelers-only posts", () => {
    expect(sharedPosts([post("a"), post("b", { travelers_only: true })]).map((p) => p.id)).toEqual(["a"]);
    expect(sharedPosts(undefined)).toEqual([]);
  });
});

describe("tripChapters: the trip city by city", () => {
  it("groups days by city in trip order, counting the stops that happened (not flights) and the photos", () => {
    const transit: RecapDayInput = { date: "2026-11-08", city: "transit", title: "Fly", stops: [] };
    const posts = [post("a", { photos: ["p1", "p2"] }), post("b", { trip_date: "2026-11-10", photos: ["p3"] })];
    const chapters = tripChapters(buildRecapDays([day2, day, transit], presence, posts));
    expect(chapters.map((c) => [c.city, c.from, c.to, c.days, c.went, c.photos.map((p) => p.id)])).toEqual([
      ["lisbon", "2026-11-09", "2026-11-09", 1, 2, ["p1", "p2"]],
      ["lagos", "2026-11-10", "2026-11-10", 1, 0, ["p3"]],
    ]);
  });
  it("covers a chapter with a described photo, else the middle one", () => {
    expect(coverPhoto(photosInOrder([post("a", { photos: ["p1", "p2", "p3"] })]))?.id).toBe("p2");
    expect(coverPhoto(photosInOrder([post("a", { photos: ["p1", "p2", "p3"], captions: { p3: "Dawn" } })]))?.id).toBe("p3");
    expect(coverPhoto([])).toBeUndefined();
  });
});

describe("spreadPhotos: a few photos from across the trip", () => {
  const dayPost = (d: number, n: number) => post(`d${d}`, { trip_date: `2026-11-${d}`, created_at: `2026-11-${d}T09:00:00Z`, photos: Array.from({ length: n }, (_, i) => `${d}-${i}`) });
  it("takes one photo each from evenly spaced days, in trip order", () => {
    const all = photosInOrder([20, 15, 16, 17, 18, 19, 21, 22, 23, 24].map((d) => dayPost(d, 2)));
    expect(spreadPhotos(all, 5).map((p) => p.id)).toEqual(["16-0", "18-0", "20-0", "22-0", "24-0"]);
  });
  it("goes round the days again when there are fewer days than photos wanted", () => {
    const all = photosInOrder([dayPost(15, 3), dayPost(16, 1)]);
    expect(spreadPhotos(all, 3).map((p) => p.id)).toEqual(["15-0", "15-1", "16-0"]);
    expect(spreadPhotos(all, 9)).toHaveLength(4);
    expect(spreadPhotos([], 5)).toEqual([]);
  });
});
