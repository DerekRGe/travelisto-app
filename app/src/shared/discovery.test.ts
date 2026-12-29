/** Discovery's shared rules (src/shared/discovery.ts): which pages belong to a source, and how a list of sites is named. */
import { describe, expect, it } from "vitest";
import { optionIndex, pageOnSource, sourcesRevision } from "./discovery";
import type { TripSource } from "./trip-sources";

describe("pageOnSource", () => {
  it("a whole site takes every page of its host, with or without www, and of a host under it", () => {
    const site = "https://listings.example.com";
    expect(pageOnSource("https://listings.example.com", site)).toBe(true);
    expect(pageOnSource("https://listings.example.com/any/page?x=1", site)).toBe(true);
    expect(pageOnSource("https://www.listings.example.com/page", site)).toBe(true);
    expect(pageOnSource("https://events.listings.example.com/page", site)).toBe(true);
    expect(pageOnSource("https://notlistings.example.com/page", site)).toBe(false);
    expect(pageOnSource("https://example.com/page", site)).toBe(false);
    expect(pageOnSource("not an address", site)).toBe(false);
  });

  it("a section takes the pages at or under it only: never a sibling path, a longer name or another host", () => {
    const section = "https://guide.example.org/eat";
    // The section itself and what is under it.
    expect(pageOnSource("https://guide.example.org/eat", section)).toBe(true);
    expect(pageOnSource("https://guide.example.org/eat/", section)).toBe(true);
    expect(pageOnSource("https://guide.example.org/eat/noodles/corner?page=2", section)).toBe(true);
    expect(pageOnSource("https://www.guide.example.org/eat/noodles", section)).toBe(true);
    // Elsewhere on the same host.
    expect(pageOnSource("https://guide.example.org/drink", section)).toBe(false);
    expect(pageOnSource("https://guide.example.org/eatery", section)).toBe(false);
    expect(pageOnSource("https://guide.example.org/eat-out/x", section)).toBe(false);
    expect(pageOnSource("https://guide.example.org", section)).toBe(false);
    expect(pageOnSource("https://guide.example.org/Eat/x", section)).toBe(false);
    // A path that climbs out of the section is read as the address it is.
    expect(pageOnSource("https://guide.example.org/eat/../drink", section)).toBe(false);
    expect(pageOnSource("https://guide.example.org/eat/%2e%2e/drink", section)).toBe(false);
    // A section is one host's: a host under it is another site.
    expect(pageOnSource("https://blog.guide.example.org/eat/x", section)).toBe(false);
  });
});

describe("optionIndex", () => {
  type Named = Parameters<ReturnType<typeof optionIndex>["find"]>[0];
  const finds = (kept: Named, other: Named) => {
    const index = optionIndex();
    index.add(kept, "kept");
    return index.find(other) === "kept";
  };
  /** Whether b is found when a is kept, and a when b is. */
  const same = (a: string, b: string, cityB = "Lisbon", kindB = "restaurant") => {
    const x = { kind: "restaurant", name: a, city: "lisbon" };
    const y = { kind: kindB, name: b, city: cityB };
    return [finds(x, y), finds(y, x)];
  };

  it.each([
    ["Corner Noodles", "corner NOODLES"],
    ["Corner Noodles", "The Corner Noodles"],
    ["Corner Noodles", "Corner Noodles at Pier 3"],
    ["The Corner Noodles", "Corner Noodles, Pier 3"],
    ["Corner Noodles", "Corner Noodles (Pier 3)"],
  ])("%s is %s, either way round", (a, b) => expect(same(a, b)).toEqual([true, true]));

  it.each([
    ["Harbour Walk", "Harbour Walk Cruise"],
    ["Corner Noodles", "Corner Noodles: Test Kitchen"],
    ["Harbour Walk", "Harbour Walk - Night Tour"],
    ["Corner Noodles at Pier 3", "Corner Noodles at Hill Street"],
    ["Noodles", "Corner Noodles"],
  ])("%s is not %s", (a, b) => expect(same(a, b)).toEqual([false, false]));

  it("another city, or another kind of thing, is another option", () => {
    expect(same("Corner Noodles", "Corner Noodles", "Sintra")).toEqual([false, false]);
    expect(same("Corner Noodles", "Corner Noodles", "Lisbon", "shop")).toEqual([false, false]);
  });
});

describe("sourcesRevision", () => {
  const a: TripSource = { url: "https://guide.example.org/eat", label: null, kinds: ["food"] };
  const b: TripSource = { url: "https://listings.example.com", label: "Listings", kinds: ["food", "things"] };
  it("is the same for the same list and different for any other", () => {
    expect(sourcesRevision([a, b])).toBe(sourcesRevision([{ ...a }, { ...b }]));
    const others = [[], [a], [b, a], [a, { ...b, kinds: ["food"] }], [a, { ...b, label: null }]] as TripSource[][];
    const seen = new Set(others.map(sourcesRevision));
    expect(seen.size).toBe(others.length);
    expect(seen.has(sourcesRevision([a, b]))).toBe(false);
  });
});
