import { describe, expect, it } from "vitest";
import type { IndexedItem } from "@/lib/items";
import type { ContentBundle } from "@/shared/schema";
import { dayItems, kindFor, searchItems } from "./journal-items";

const entry = (id: string, kind: string, name_en: string, status = "chosen", name_local?: string) => [id, { id, kind, name_en, name_local, status }] as [string, IndexedItem];
const index = new Map([
  entry("duck", "restaurant", "1949 Duck", "chosen", "\u5168\u9e2d\u5b63"),
  entry("duck2", "restaurant", "Duck de Chine", "suggested"),
  entry("gone", "restaurant", "Duck Gone", "rejected"),
  entry("hotel", "hotel", "Eastern House"),
  entry("g367", "transport", "G367 Lisbon → Lagos"),
  entry("metro", "transport", "Metro L2"),
  entry("dest-bj", "destination", "Lisbon"),
]);
const data = {
  hotels: [{ id: "hotel", city: "Lisbon" }],
  days: [{ date: "2026-11-12", overnight: "hotel", stops: [{ ref: "duck" }, { ref: "gone" }, { title: "free" }] }],
  transport: [{ id: "g367", kind: "hsr", date: "2026-11-12" }, { id: "metro", kind: "metro", date: "2026-11-12" }, { id: "other", kind: "hsr", date: "2026-11-13" }],
} as unknown as ContentBundle;

describe("journal item picker", () => {
  it("offers the day's stops, trains and hotel, without rejected items", () => {
    expect(dayItems(data, index, "2026-11-12").map((x) => x.id)).toEqual(["duck", "g367", "hotel"]);
  });
  it("finds by English or local-script, chosen first, and never a city or a rejected item", () => {
    expect(searchItems(index, "duck").map((x) => x.id)).toEqual(["duck", "duck2"]);
    expect(searchItems(index, "\u5168\u9e2d").map((x) => x.id)).toEqual(["duck"]);
    expect(searchItems(index, "lisbon").map((x) => x.id)).toEqual(["g367"]);
  });
  it("files a train under travel and a restaurant under food", () => {
    expect(kindFor({ id: "a", kind: "transport", name: "G" })).toBe("travel");
    expect(kindFor({ id: "a", kind: "restaurant", name: "D" })).toBe("food");
  });
});
