import { describe, expect, it } from "vitest";
import { type ExploreAdded, itemOfDraftRow, withAdded, withExploreAdded } from "./explore-added";
import type { ContentBundle } from "./schema";

const bundle = (over: Partial<Record<string, unknown>> = {}) =>
  ({ generatedAt: "2026-12-25T00:00:00Z", destinations: [], hotels: [], restaurants: [{ id: "old-diner", status: "chosen", name_en: "Old Diner", city: "lisbon" }], shopping: [], experiences: [], transport: [], places: [], ...over }) as unknown as ContentBundle;
const entry = (id: string, kind: ExploreAdded["kind"] = "restaurant", over: Partial<ExploreAdded> = {}): ExploreAdded => ({ id, kind, details_coming: true, item: { id, status: "suggested", name_en: id, city: "lisbon" }, ...over });
const ids = (b: ContentBundle, c: "restaurants" | "hotels" | "experiences" | "shopping") => (b[c] as { id: string }[]).map((r) => r.id);

describe("withExploreAdded: the published plan with the options added by hand since", () => {
  it("puts each option at the end of its own list", () => {
    const b = withExploreAdded(bundle(), [entry("corner-noodles"), entry("new-inn", "hotel"), entry("new-walk", "experience"), entry("new-market", "shop")]);
    expect(ids(b, "restaurants")).toEqual(["old-diner", "corner-noodles"]);
    expect(ids(b, "hotels")).toEqual(["new-inn"]);
    expect(ids(b, "experiences")).toEqual(["new-walk"]);
    expect(ids(b, "shopping")).toEqual(["new-market"]);
  });

  it("gives back the same bundle when there is nothing to add, and never changes the one it was given", () => {
    const b = bundle();
    expect(withExploreAdded(b, undefined)).toBe(b);
    expect(withExploreAdded(b, [])).toBe(b);
    // Published already: the entry only carries the mark.
    expect(withExploreAdded(b, [{ id: "old-diner", kind: "restaurant", details_coming: true }])).toBe(b);
    withExploreAdded(b, [entry("corner-noodles")]);
    expect(ids(b, "restaurants")).toEqual(["old-diner"]);
  });

  it("the published row wins over an entry with its id, whatever its kind, and an id is listed once", () => {
    const b = withExploreAdded(bundle(), [entry("old-diner", "shop"), entry("twice"), entry("twice")]);
    expect(ids(b, "shopping")).toEqual([]);
    expect(ids(b, "restaurants")).toEqual(["old-diner", "twice"]);
  });

  it("ignores a kind the quick add does not write", () => {
    const b = bundle();
    expect(withExploreAdded(b, [{ ...entry("a-flight"), kind: "transport" as never }])).toBe(b);
  });
});

describe("itemOfDraftRow: a draft row as the lists read it, before the server's copy arrives", () => {
  it("leaves empty cells out and reads the coordinates as numbers", () => {
    expect(itemOfDraftRow({ id: "corner-noodles", status: "suggested", name_en: "Corner Noodles", city: "lisbon", tier: "local", lat: "41.4037", lng: "2.1745", cuisine: "" })).toEqual({
      id: "corner-noodles",
      status: "suggested",
      name_en: "Corner Noodles",
      city: "lisbon",
      tier: "local",
      lat: 41.4037,
      lng: 2.1745,
    });
  });

  it("drops coordinates that are not numbers, and a row with no name is no item", () => {
    expect(itemOfDraftRow({ id: "x", status: "suggested", name_en: "X", lat: "north", lng: "2" })).toEqual({ id: "x", status: "suggested", name_en: "X", lng: 2 });
    expect(itemOfDraftRow({ id: "x", status: "suggested", name_en: "" })).toBeNull();
  });
});

describe("withAdded", () => {
  it("adds an entry, or puts it in place of the one with its id", () => {
    const first = withAdded(undefined, entry("a"));
    expect(first.map((e) => e.id)).toEqual(["a"]);
    const again = withAdded(withAdded(first, entry("b")), entry("a", "restaurant", { details_coming: false }));
    expect(again.map((e) => [e.id, e.details_coming])).toEqual([
      ["b", true],
      ["a", false],
    ]);
  });
});
