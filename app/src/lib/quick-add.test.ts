import { describe, expect, it } from "vitest";
import { ITEM_KIND } from "@/shared/plan/source";
import { Experience, Hotel, Restaurant, Shop } from "@/shared/schema";
import { KIND_META } from "./items";
import { buildQuickRow, findDuplicate, groupOfCollection, keptLink, kindOfCollection, linkState, outcomeOf, QUICK_COLLECTIONS, quickCities } from "./quick-add";

describe("findDuplicate: the option that city already has under this name", () => {
  const items: Record<string, { rows: Record<string, string>[] }> = {
    restaurants: { rows: [{ id: "corner-noodles", name_en: "Corner Noodles", name_local: "街角面", city: "lisbon", status: "suggested" }, { id: "gone-grill", name_en: "Gone Grill", city: "lisbon", status: "rejected", reason: "Closed" }] },
    shopping: { rows: [{ id: "night-market", name_en: "Night Market", city: "lisbon", status: "chosen" }] },
    hotels: { rows: [{ id: "harbour-inn", name_en: "Harbour Inn", city: "Lisbon", status: "suggested" }] },
  };

  it("matches the name whatever its case, spacing or punctuation, and the local-script name as written", () => {
    expect(findDuplicate(items, "restaurants", "lisbon", "  corner   noodles! ")).toEqual({ collection: "restaurants", id: "corner-noodles", name: "Corner Noodles" });
    expect(findDuplicate(items, "restaurants", "lisbon", "街角面")?.id).toBe("corner-noodles");
  });

  it("a name with no Latin letters is compared as text with both name fields: a row may hold its only name in name_en", () => {
    const local: Record<string, { rows: Record<string, string>[] }> = { restaurants: { rows: [{ id: "r-1", name_en: "街角面", city: "lisbon", status: "suggested" }, { id: "r-2", name_en: "Ｃａｆé　Ｓｏｌ", name_local: "ソル　カフェ", city: "lisbon", status: "suggested" }] } };
    expect(findDuplicate(local, "restaurants", "lisbon", " 街角面 ")?.id).toBe("r-1");
    expect(findDuplicate(local, "restaurants", "lisbon", "街角")).toBeNull();
    // Width and spacing aside, as the same text.
    expect(findDuplicate(local, "restaurants", "lisbon", "ソル カフェ")?.id).toBe("r-2");
    expect(findDuplicate(local, "restaurants", "sintra", "街角面")).toBeNull();
  });

  it("only in the same city, and a city written as a name is the same city", () => {
    expect(findDuplicate(items, "restaurants", "sintra", "Corner Noodles")).toBeNull();
    expect(findDuplicate(items, "hotels", "lisbon", "Harbour Inn")?.id).toBe("harbour-inn");
  });

  it("looks in the other Explore kinds too, the chosen kind first, and counts an option that was turned down", () => {
    expect(findDuplicate(items, "restaurants", "lisbon", "Night market")).toEqual({ collection: "shopping", id: "night-market", name: "Night Market" });
    expect(findDuplicate(items, "experiences", "lisbon", "Gone Grill")?.id).toBe("gone-grill");
  });

  it("finds nothing for a new name, an empty name or no city", () => {
    expect(findDuplicate(items, "restaurants", "lisbon", "Somewhere New")).toBeNull();
    expect(findDuplicate(items, "restaurants", "lisbon", "  ")).toBeNull();
    expect(findDuplicate(items, "restaurants", "", "Corner Noodles")).toBeNull();
  });
});

const base = { city: "lisbon", mapLink: "", me: "acct-1", today: "2027-01-25", taken: new Set<string>() };
const SCHEMAS = { restaurants: Restaurant, hotels: Hotel, experiences: Experience, shopping: Shop };

describe("the kinds the quick add offers come from the Explore kinds", () => {
  it("each is an item kind with an Explore page of its own", () => {
    for (const c of QUICK_COLLECTIONS) {
      expect(KIND_META[kindOfCollection(c)], c).toBeDefined();
      expect(ITEM_KIND[c]).toBe(kindOfCollection(c));
    }
    expect(QUICK_COLLECTIONS.map(groupOfCollection)).toEqual(["food", "hotels", "experiences", "shopping"]);
  });
});

describe("buildQuickRow", () => {
  it("makes a row each schema accepts, as an idea by the person, whatever the kind", () => {
    for (const collection of QUICK_COLLECTIONS) {
      const { row, key, coll } = buildQuickRow({ ...base, collection, name: "  Corner Noodles ", point: { lat: 41.4037, lng: 2.1745 } });
      expect(coll).toBe(collection);
      expect(key).toBe("corner-noodles");
      expect(row).toMatchObject({ id: key, status: "suggested", suggested_by: "acct-1", name_en: "Corner Noodles", city: "lisbon", lat: "41.4037", lng: "2.1745" });
      const parsed = SCHEMAS[collection].safeParse(row);
      expect(parsed.success, `${collection}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
  });

  it("keeps the link as the source and says where the idea came from, except on a hotel (no such columns)", () => {
    const link = "https://maps.app.goo.gl/abc";
    const food = buildQuickRow({ ...base, collection: "restaurants", name: "A", mapLink: `Dinner ${link}`, point: null }).row;
    expect(food).toMatchObject({ source_url: link, source_type: "idea", added_on: "2027-01-25" });
    expect(food.lat).toBeUndefined();
    const hotel = buildQuickRow({ ...base, collection: "hotels", name: "A", mapLink: link, point: null }).row;
    expect(hotel).toMatchObject({ source_url: link });
    expect(hotel.source_type).toBeUndefined();
    expect(Hotel.safeParse(hotel).success).toBe(true);
  });

  it("saves a row with no link, no point and no person", () => {
    const { row } = buildQuickRow({ ...base, collection: "shopping", name: "Market", me: null });
    expect(row.lat).toBeUndefined();
    expect(row.source_url).toBeUndefined();
    expect(row.suggested_by).toBeUndefined();
    expect(Shop.safeParse(row).success).toBe(true);
  });

  it("takes an id nobody has, across every kind", () => {
    const taken = new Set(["corner-noodles", "corner-noodles-2"]);
    expect(buildQuickRow({ ...base, collection: "experiences", name: "Corner Noodles", taken }).key).toBe("corner-noodles-3");
  });
});

describe("the map link field", () => {
  it("says what it found while someone types", () => {
    expect(linkState("")).toBe("empty");
    expect(linkState("https://maps.apple.com/?ll=1.3,103.8")).toBe("found");
    expect(linkState("https://maps.app.goo.gl/abc")).toBe("short");
    expect(linkState("https://www.google.com/maps/place/Some+Cafe")).toBe("none");
    expect(linkState("nonsense")).toBe("none");
  });
  it("keeps only an http(s) address", () => {
    expect(keptLink("see https://maps.apple.com/?ll=1,2 ok")).toBe("https://maps.apple.com/?ll=1,2");
    expect(keptLink("geo:1.3,103.8")).toBeUndefined();
    expect(keptLink("")).toBeUndefined();
  });
  it("tells plotted from not plotted from no link", () => {
    expect(outcomeOf("", null)).toBe("no-link");
    expect(outcomeOf("https://x.example/a", null)).toBe("not-plotted");
    expect(outcomeOf("https://x.example/a", { lat: 1, lng: 2 })).toBe("plotted");
  });
});

describe("quickCities", () => {
  it("lists the destinations by the short name rows use, without rejected ones", () => {
    expect(quickCities([{ id: "dest-lisbon", name_en: "Lisbon", status: "chosen" }, { id: "dest-gone", name_en: "Gone", status: "rejected" }])).toEqual([{ slug: "lisbon", name: "Lisbon" }]);
  });
});
