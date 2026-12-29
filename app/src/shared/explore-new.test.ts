import { describe, expect, it } from "vitest";
import { DISCOVER_NEW_DAYS } from "./discovery";
import { type ExploreNew, newForMe, NO_EXPLORE_NEWS } from "./explore-new";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const MON = "2026-11-30T09:00:00.000Z";
const TUE = "2026-12-01T09:00:00.000Z";
const WED = "2026-12-02T09:00:00.000Z";
const found: ExploreNew["found"] = [
  { id: "corner-noodles", kind: "restaurant", at: WED },
  { id: "quay-bakery", kind: "restaurant", at: MON },
  { id: "harbour-lights", kind: "experience", at: TUE },
  { id: "old-market", kind: "shop", at: TUE },
];
const everything: Parameters<typeof newForMe>[1] = { inPlan: () => true, reacted: () => false };
const ids = (news: ExploreNew, has = everything, now = NOW) => {
  const mine = newForMe(news, has, now);
  return { restaurant: mine.restaurant.map((f) => f.id), experience: mine.experience.map((f) => f.id), shop: mine.shop.map((f) => f.id), hotel: mine.hotel.map((f) => f.id) };
};

describe("what is new for me in Explore", () => {
  it("with nothing found, nothing is new", () => {
    expect(ids(NO_EXPLORE_NEWS)).toEqual({ restaurant: [], experience: [], shop: [], hotel: [] });
  });

  it("someone who has seen none sees every found option as new, by list, newest first", () => {
    expect(ids({ found, seen: [] })).toEqual({ restaurant: ["corner-noodles", "quay-bakery"], experience: ["harbour-lights"], shop: ["old-market"], hotel: [] });
  });

  it("seeing an option clears that option only: the others in its list stay new, whenever they were found", () => {
    // The newest find in Food was on my screen; the older one was behind a filter.
    expect(ids({ found, seen: ["corner-noodles"] })).toEqual({ restaurant: ["quay-bakery"], experience: ["harbour-lights"], shop: ["old-market"], hotel: [] });
    expect(ids({ found, seen: ["quay-bakery"] }).restaurant).toEqual(["corner-noodles"]);
    expect(ids({ found, seen: ["corner-noodles", "quay-bakery", "harbour-lights", "old-market"] })).toEqual({ restaurant: [], experience: [], shop: [], hotel: [] });
  });

  it("an option I reacted to is not new, whether or not I saw its card", () => {
    const reacted = new Set(["corner-noodles", "old-market"]);
    expect(ids({ found, seen: [] }, { inPlan: () => true, reacted: (id) => reacted.has(id) })).toEqual({ restaurant: ["quay-bakery"], experience: ["harbour-lights"], shop: [], hotel: [] });
  });

  it("an option the plan I see does not hold is not new: not published yet, or rejected since", () => {
    const published = new Set(["quay-bakery", "old-market"]);
    expect(ids({ found, seen: [] }, { inPlan: (id) => published.has(id), reacted: () => false })).toEqual({ restaurant: ["quay-bakery"], experience: [], shop: ["old-market"], hotel: [] });
  });

  it("a find stops being new after the days it is news for, even in an answer this device kept", () => {
    const day = 24 * 3_600_000;
    const lastDay = Date.parse(MON) + DISCOVER_NEW_DAYS * day;
    expect(ids({ found, seen: [] }, everything, lastDay).restaurant).toEqual(["corner-noodles", "quay-bakery"]);
    expect(ids({ found, seen: [] }, everything, lastDay + 1).restaurant).toEqual(["corner-noodles"]);
    expect(ids({ found, seen: [] }, everything, Date.parse(WED) + DISCOVER_NEW_DAYS * day + 1)).toEqual({ restaurant: [], experience: [], shop: [], hotel: [] });
  });

  it("orders by the moment found, however the time is written", () => {
    // The same instant with and without milliseconds, and one a second later written without them.
    const mixed: ExploreNew["found"] = [
      { id: "a", kind: "shop", at: "2026-12-02T09:00:00.000Z" },
      { id: "b", kind: "shop", at: "2026-12-02T09:00:01Z" },
      { id: "c", kind: "shop", at: "2026-12-02T09:00:00Z" },
    ];
    expect(ids({ found: mixed, seen: [] }).shop).toEqual(["b", "a", "c"]);
  });
});
