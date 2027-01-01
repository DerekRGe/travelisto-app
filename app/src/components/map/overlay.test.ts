import { describe, expect, it } from "vitest";
import type { IndexedItem } from "@/lib/items";
import { stopKindOf } from "@/components/itinerary/StopEdits";
import { categoryOf } from "./categories";
import { dayCities, nearest, nearRows, overlayCandidates, overlayOf, overlayPin } from "./overlay";
import type { MapPin } from "./types";

const at = (id: string, kind: IndexedItem["kind"], city: string, lat: number | undefined, lng: number | undefined, status = "suggested", extra: object = {}) =>
  ({ id, kind, city, lat, lng, status, name_en: id, name_local: `${id}\u4e2d\u6587`, href: `/x#${id}`, item: { id, ...extra } }) as unknown as IndexedItem;

const index = new Map(
  [
    at("r-soup", "restaurant", "faraway", 31.23, 121.47),
    at("r-duck", "restaurant", "lisbon", 39.9, 116.4, "chosen"),
    at("r-gone", "restaurant", "faraway", 31.23, 121.48, "rejected"),
    at("r-nowhere", "restaurant", "faraway", undefined, undefined),
    at("r-lunch", "restaurant", "faraway", 31.24, 121.49, "chosen"),
    at("e-garden", "experience", "faraway", 31.227, 121.492, "chosen", { kind: "sight" }),
    at("e-show", "experience", "faraway", 31.22, 121.46, "shortlisted", { kind: "show" }),
    at("s-tea", "shop", "seacliff", 31.3, 120.6),
    at("p-station", "place", "faraway", 31.2, 121.3, undefined, { kind: "station" }),
    at("p-area", "place", "faraway", 31.21, 121.44, undefined, { kind: "area" }),
    at("h-hotel", "hotel", "faraway", 31.23, 121.47, "chosen"),
    at("t-train", "transport", "seacliff", 31.3, 120.6, "chosen"),
  ].map((x) => [x.id, x]),
);

describe("overlays for a day", () => {
  it("sorts researched places into Food, Sights and experiences, and Shopping", () => {
    expect(["r-soup", "e-show", "p-area", "s-tea", "p-station", "h-hotel"].map((id) => overlayOf(index.get(id)!))).toEqual(["food", "sights", "sights", "shopping", null, null]);
  });

  it("draws from the day's city and the cities its stops are in, never from a train's", () => {
    expect([...dayCities("faraway", ["s-tea", "t-train", undefined], index)].sort()).toEqual(["faraway", "seacliff"]);
    expect([...dayCities("transit", ["r-duck"], index)]).toEqual(["lisbon"]);
  });

  it("offers every status but rejected, only with coordinates, and nothing already on the day", () => {
    const found = overlayCandidates(index, { cities: new Set(["faraway"]), exclude: new Set(["r-lunch"]) });
    expect(found.map((c) => [c.item.id, c.layer])).toEqual([
      ["e-garden", "sights"],
      ["e-show", "sights"],
      ["p-area", "sights"],
      ["r-soup", "food"],
    ]);
  });

  it("keeps only what was chosen for family after the trip", () => {
    const found = overlayCandidates(index, { cities: new Set(["faraway"]), exclude: new Set(), decidedOnly: true });
    expect(found.map((c) => c.item.id)).toEqual(["e-garden", "r-lunch"]);
  });

  it("draws an overlay pin outlined in its category colour, named on the map", () => {
    const pin = overlayPin({ item: index.get("e-show")!, layer: "sights" }, "/experiences#e-show");
    expect(pin).toMatchObject({ id: "e-show", color: "var(--cat-sight)", icon: "ticket", look: "outline", showLabel: true, labelLocal: "e-show\u4e2d\u6587", href: "/experiences#e-show" });
    expect(overlayPin({ item: index.get("e-garden")!, layer: "sights" }, "").icon).toBe("sight");
    expect(overlayPin({ item: index.get("r-soup")!, layer: "food" }, "").color).toBe("var(--cat-food)");
  });

  it("adds each item as the right kind of stop", () => {
    expect(["r-soup", "e-garden", "e-show", "s-tea", "p-area", "h-hotel"].map((id) => stopKindOf(index.get(id)!))).toEqual(["meal", "sight", "show", "shopping", "sight", "hotel"]);
  });

  it("gives stations and pickups their own categories", () => {
    expect(categoryOf(index.get("p-station"))).toBe("transport");
    expect(categoryOf(undefined, "meal")).toBe("food");
    expect(categoryOf(undefined)).toBe("place");
  });
});

describe("the Near list", () => {
  const pin = (id: string, lat: number, lng: number, extra: Partial<MapPin> = {}): MapPin => ({ id, lat, lng, label: id, ...extra });
  const pins = [pin("far", 31.3, 121.6), pin("near", 31.2305, 121.4705), pin("me", 31.23, 121.47, { look: "me" }), pin("mid", 31.235, 121.48)];

  it("sorts by distance from the nearest origin, with walking or ride minutes, and never lists me", () => {
    const rows = nearRows(pins, [{ lat: 31.23, lng: 121.47 }]);
    expect(rows.map((r) => r.pin.id)).toEqual(["near", "mid", "far"]);
    expect(rows[0].km).toBeLessThan(0.1);
    expect(rows[0].travel).toBeUndefined(); // right there
    expect(rows[1].travel).toMatchObject({ mode: "walk" });
    expect(rows[2].travel).toMatchObject({ mode: "ride" });
  });

  it("measures from the closest of several origins (the day's stops)", () => {
    const rows = nearRows(pins, [{ lat: 31.3, lng: 121.6 }, { lat: 31.23, lng: 121.47 }]);
    expect(rows[0].km).toBeLessThan(0.01);
    expect(rows.map((r) => r.pin.id)).toEqual(["far", "near", "mid"]);
  });

  it("puts the day's own stops first, with no distance to themselves", () => {
    const stop = pin("stop-0", 31.3, 121.6, { number: 1 });
    const rows = nearRows([pins[1], stop], [stop]);
    expect(rows.map((r) => [r.pin.id, r.km == null])).toEqual([
      ["stop-0", true],
      ["near", false],
    ]);
  });

  it("keeps the given order with no origin", () => {
    const rows = nearRows(pins, []);
    expect(rows.map((r) => [r.pin.id, r.km])).toEqual([
      ["far", undefined],
      ["near", undefined],
      ["mid", undefined],
    ]);
  });

  it("finds the nearest stop for the pin card", () => {
    const stops = [pin("stop-0", 31.3, 121.6, { number: 1 }), pin("stop-2", 31.231, 121.471, { number: 3 })];
    expect(nearest({ lat: 31.23, lng: 121.47 }, stops)?.to.number).toBe(3);
    expect(nearest({ lat: 31.23, lng: 121.47 }, [])).toBeUndefined();
  });
});
