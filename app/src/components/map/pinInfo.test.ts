import { describe, expect, it } from "vitest";
import type { Place } from "@/shared/schema";
import type { IndexedItem } from "@/lib/items";
import { describeItem } from "./pinInfo";

const place = (extra: Partial<Place>): IndexedItem =>
  ({ id: "pl-1", kind: "place", name_en: "A spot", city: "c", item: { id: "pl-1", kind: "other", name_en: "A spot", city: "c", lat: 1, lng: 1, notes: "A traveler gave this address.", address_local: "12 Rose St", ...extra } }) as unknown as IndexedItem;

describe("a place's pin card", () => {
  it("shows the place's notes", () => {
    expect(describeItem(place({}), []).note).toBe("A traveler gave this address.");
  });

  it("skips the notes of a private place (triage's bookkeeping), and keeps its address", () => {
    const info = describeItem(place({ private: "yes" }), []);
    expect(info.note).toBeUndefined();
    expect(info.address_local).toBe("12 Rose St");
  });
});
