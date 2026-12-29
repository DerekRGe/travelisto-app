import { describe, expect, it } from "vitest";
import { splitStopTitle, summarizeLeg, withoutAddress, withoutSources } from "./Timeline";

describe("splitStopTitle", () => {
  it("drops any local-script text and splits off the bracketed note", () => {
    expect(splitStopTitle("Hillfield Movie Set \u30fb (bring passports, security check)")).toEqual({ name: "Hillfield Movie Set", note: "bring passports, security check" });
    expect(splitStopTitle("Dinner: Kai Whaka (seafood platter)")).toEqual({ name: "Dinner: Kai Whaka", note: "seafood platter" });
  });
  it("keeps plain titles whole", () => {
    expect(splitStopTitle("Lunch near the Square or Riverside")).toEqual({ name: "Lunch near the Square or Riverside", note: undefined });
  });
});

describe("splitStopTitle and booked", () => {
  it("leaves saying it's booked to the chip", () => {
    expect(splitStopTitle("Alex: NZ524 Faraway to Lisbon (booked)").note).toBeUndefined();
    expect(splitStopTitle("Airport shuttle (booked, front seat)").note).toBe("front seat");
    expect(splitStopTitle("Dinner (2-star, table for 3 booked)").note).toBe("2-star, table for 3");
  });
});

describe("summarizeLeg", () => {
  it("reads the mode and the time from researched directions", () => {
    expect(summarizeLeg("On foot, ~15 min from the hotel. Walking from the Square you come in at the top")).toEqual({ mode: "walk", duration: "15 min" });
    expect(summarizeLeg("Shuttle bus from Lisbon Airport into the city (~27 min), then ~10 min walk south")).toEqual({ mode: "metro", duration: "27 min" });
    expect(summarizeLeg("Uber or the official taxi queue from Lisbon Airport, about 45-60 min in the evening")).toEqual({ mode: "car", duration: "45–60 min" });
    expect(summarizeLeg("The driver meets us at the hotel lane. Hillfield is about 70 km")).toEqual({ mode: "car" });
  });
  it("doesn't mistake the walk to the station for the journey", () => {
    expect(summarizeLeg("Bus from Cathedral Square (~8 min walk from the hotel) to the Gondola: ~20 min")).toEqual({ mode: "metro", duration: "20 min" });
    expect(summarizeLeg("Walk ~8 min to the bus stop. Bus one stop")).toEqual({ mode: "metro" });
  });
  it("copes with no mode", () => {
    expect(summarizeLeg("Inside the Botanic Gardens, by the rose garden")).toEqual({ mode: undefined });
  });
});

describe("withoutSources", () => {
  it("removes research bookkeeping only", () => {
    expect(withoutSources("Bring passports. (source: example-tour.com, checked 2026-09-30)")).toBe("Bring passports.");
    expect(withoutSources("Open daily (11:00-22:00). (sources: a.com (map), b.com, checked 2026-10-01) Book ahead.")).toBe("Open daily (11:00-22:00). Book ahead.");
    expect(withoutSources("(source: x)")).toBeUndefined();
  });
});

describe("withoutAddress (#131: an event folded before the fix kept its address in its notes)", () => {
  it("drops a leading copy of the place's address, and keeps everything else", () => {
    expect(withoutAddress("12 Rose St · Bring a dish", "12 Rose St")).toBe("Bring a dish");
    expect(withoutAddress("12 Rose St", "12 Rose St")).toBeUndefined();
    expect(withoutAddress("Bring a dish", "12 Rose St")).toBe("Bring a dish");
    expect(withoutAddress("Meet at 12 Rose St · then walk", "12 Rose St")).toBe("Meet at 12 Rose St · then walk");
    expect(withoutAddress("12 Rose St · Bring a dish", undefined)).toBe("12 Rose St · Bring a dish");
    expect(withoutAddress(undefined, "12 Rose St")).toBeUndefined();
  });
});
