import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { familyRedirect, roleLinks } from "./links";

const empty = { destinations: [], hotels: [], restaurants: [], shopping: [], experiences: [], transport: [], places: [], days: [], images: {} };
const data = {
  ...empty,
  destinations: [{ id: "dest-lisbon", name_en: "Lisbon", status: "chosen" }, { id: "dest-porto", name_en: "Porto", status: "chosen" }],
  hotels: [{ id: "h-bj", name_en: "Hotel", city: "Lisbon", status: "chosen" }],
  restaurants: [{ id: "r-duck", name_en: "Duck", city: "lisbon", status: "chosen" }, { id: "r-spare", name_en: "Spare", city: "lisbon", status: "chosen" }, { id: "r-nowhere", name_en: "Nowhere", city: "lhasa", status: "chosen" }],
  transport: [{ id: "t-1", kind: "flight", from_city: "faraway", to_city: "lisbon", date: "2026-11-08", status: "chosen" }],
  places: [{ id: "p-peking", name_en: "Airport", city: "lisbon", kind: "airport" }],
  days: [
    { date: "2026-11-08", city: "lisbon", title: "Arrive", overnight: "h-bj", stops: [{ title: "Land" }] },
    { date: "2026-11-09", city: "lisbon", title: "Food", overnight: "h-bj", stops: [{ title: "Duck", ref: "r-duck" }, { title: "No ref left" }] },
    { date: "2026-11-10", city: "lisbon", title: "Food again", overnight: "h-bj", stops: [{ title: "Duck again", ref: "r-duck" }] },
    { date: "2026-11-11", city: "seacliff", title: "Day trip", overnight: "h-bj", stops: [] },
  ],
} as unknown as ContentBundle;

describe("roleLinks", () => {
  const family = roleLinks(data, true);
  const traveler = roleLinks(data, false);

  it("keeps travelers on their feature pages", () => {
    expect(traveler.city("lisbon")).toBe("/destinations/lisbon");
    expect(traveler.item("r-duck")).toBe("/food#r-duck");
    expect(traveler.day("2026-12-18")).toBe("/itinerary/2026-12-18");
  });

  it("sends family to the chapter, the first day a stop is on, the hotel's first night and a leg's day", () => {
    expect(family.city("lisbon")).toBe("/itinerary#lisbon");
    expect(family.item("dest-lisbon")).toBe("/itinerary#lisbon");
    expect(family.item("r-duck")).toBe("/itinerary/2026-11-09#stop-r-duck");
    expect(family.item("h-bj")).toBe("/itinerary/2026-11-08");
    expect(family.item("t-1")).toBe("/itinerary/2026-11-08");
  });

  it("gives family the city for what isn't on a day, the day for a day-trip city", () => {
    expect(family.item("r-spare")).toBe("/itinerary#lisbon");
    expect(family.item("p-peking")).toBe("/itinerary#lisbon");
    expect(family.city("seacliff")).toBe("/itinerary#day-2026-11-11");
  });

  it("offers family nothing that their bundle can't open", () => {
    expect(family.item("r-nowhere")).toBeUndefined();
    expect(family.item("gone")).toBeUndefined();
    expect(family.city("wintervale")).toBeUndefined();
    expect(family.item("dest-porto")).toBeUndefined();
    expect(family.day("2026-11-07")).toBeUndefined();
  });

  it("redirects old traveler links for family, and only those with something to open", () => {
    expect(familyRedirect(family, "/destinations/lisbon", "")).toBe("/itinerary#lisbon");
    expect(familyRedirect(family, "/destinations/lisbon", "#p-peking")).toBe("/itinerary#lisbon");
    expect(familyRedirect(family, "/food", "#r-duck")).toBe("/itinerary/2026-11-09#stop-r-duck");
    expect(familyRedirect(family, "/hotels", "")).toBeUndefined();
    expect(familyRedirect(family, "/destinations/wintervale", "")).toBeUndefined();
    expect(familyRedirect(family, "/budget", "#r-duck")).toBeUndefined();
    expect(familyRedirect(family, "/destinations/lisbon", "#r-duck")).toBe("/itinerary/2026-11-09#stop-r-duck");
    expect(familyRedirect(family, "/destinations/lisbon", "#gone")).toBe("/itinerary#lisbon");
  });

  it("survives a malformed address instead of throwing", () => {
    expect(familyRedirect(family, "/destinations/%E0%A4%A", "")).toBeUndefined();
    expect(familyRedirect(family, "/destinations/lisbon", "#%E0%A4%A")).toBe("/itinerary#lisbon");
  });
});
