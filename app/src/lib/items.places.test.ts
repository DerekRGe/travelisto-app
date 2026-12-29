import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { buildIndex } from "./items";

/** A place retired with `plan reject` (#131) keeps its row, and the index says it is rejected so every list that skips rejected rows skips it. */
describe("the item index and a retired place", () => {
  const content = {
    destinations: [],
    hotels: [],
    restaurants: [],
    shopping: [],
    experiences: [],
    transport: [],
    places: [
      { id: "pl-old", city: "lisbon", kind: "other", name_en: "Potluck", lat: 38.7, lng: -9.1, status: "rejected", reason: "The event was dropped" },
      { id: "pl-air", city: "lisbon", kind: "airport", name_en: "Airport", lat: 38.8, lng: -9.1, status: "chosen" },
    ],
    days: [],
  } as unknown as ContentBundle;

  it("carries each place's status", () => {
    const index = buildIndex(content);
    expect(index.get("pl-old")?.status).toBe("rejected");
    expect(index.get("pl-air")?.status).toBe("chosen");
  });
});
