/** A block on the day map, on the Day page (blockView) and in Edit day's suggestions and "How long". */
import { describe, expect, it } from "vitest";
import type { IndexedItem } from "@/lib/items";
import { SHOPS } from "@/shared/__fixtures__/block-day";
import { memberKey } from "@/shared/stops";
import { blockInfo, shopGroups, timeRange } from "./blockView";
import { dayMap } from "./dayPins";
import { endFor, initialLength } from "./HowLong";

const NAMES: Record<string, [string, string]> = {
  "sh-anfu-road": ["Anfu Road", "street"],
  "sh-jellycat-looknow": ["Jellycat staircase", "store"],
  "sh-tagi": ["Tagi.", "store"],
  "sh-wiggle-wiggle-anfu": ["wiggle wiggle", "store"],
  "sh-wukang-mansion-souvenirs": ["Wukang Mansion souvenirs", "store"],
  "sh-pop-mart": ["Pop Mart", "store"],
  "sh-miniso-land": ["MINISO LAND", "store"],
  "sh-adidas-nje800": ["adidas NJE800", "store"],
  "sh-haus-nowhere": ["Haus Nowhere", "store"],
  "sh-tx-huaihai": ["TX Huaihai", "mall"],
  "sh-hai550": ["HAI550", "mall"],
};
const index = new Map<string, IndexedItem>(
  Object.entries(SHOPS).map(([id, s]) => [
    id,
    { id, kind: id === "sh-dumpling" ? "restaurant" : "shop", name_en: NAMES[id]?.[0] ?? id, city: "faraway", status: s.status, lat: s.lat, lng: s.lng, href: `/shopping#${id}`, item: { kind: NAMES[id]?.[1] ?? "store" } } as unknown as IndexedItem,
  ]),
);
const KEY = "2026-11-18~sh-anfu-road";
const ANFU = ["sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs"];
const LUNCH = { lat: SHOPS["sh-dumpling"].lat, lng: SHOPS["sh-dumpling"].lng };

describe("the block card's rows", () => {
  it("walk order from the stop before, distances from the row above (the first from the anchor), keys and marks per place", () => {
    const b = blockInfo(KEY, { ref: "sh-anfu-road", refs: ANFU }, index, LUNCH, { "sh-tagi": "done" });
    expect(b.rows.map((r) => r.id)).toEqual(["sh-wiggle-wiggle-anfu", "sh-tagi", "sh-jellycat-looknow", "sh-wukang-mansion-souvenirs"]);
    expect(b.rows[0]).toMatchObject({ fromAnchor: true, key: memberKey(KEY, "sh-wiggle-wiggle-anfu") });
    expect(b.rows[1]).toMatchObject({ outcome: "done" });
    expect(b.rows.every((r) => r.km !== undefined && r.km < 0.9)).toBe(true);
    // The route meets the block at its first place.
    expect(b.point).toEqual({ lat: SHOPS["sh-wiggle-wiggle-anfu"].lat, lng: SHOPS["sh-wiggle-wiggle-anfu"].lng });
    expect(b.anchor?.id).toBe("sh-anfu-road");
  });

  it("also nearby: other shops within 800 m (the anchor and the block's own left out)", () => {
    const b = blockInfo(KEY, { ref: "sh-anfu-road", refs: ["sh-tagi", "sh-jellycat-looknow"] }, index, LUNCH);
    expect(b.nearby.map((x) => x.item.id)).toEqual(["sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs"]);
  });

  it("reads 13:00–18:00, or the time alone", () => {
    expect(timeRange({ time: "13:00", end: "18:00" })).toBe("13:00–18:00");
    expect(timeRange({ time: "13:00" })).toBe("13:00");
    expect(timeRange({ time: "evening", end: "22:00" })).toBe("evening");
  });
});

describe("suggested groups for a new block", () => {
  it("walkable groups from coordinates, nearest the day's stops first, named by their street or mall", () => {
    const groups = shopGroups(index, "faraway", [{ lat: 31.2075, lng: 121.434 }]);
    expect(groups.map((g) => g.name)).toEqual(["Anfu Road", "TX Huaihai", "Pop Mart"]);
    expect(groups[0]).toMatchObject({ near: false, anchor: { id: "sh-anfu-road" } });
    expect(groups[0].members.map((m) => m.id).sort()).toEqual([...ANFU].sort());
    expect(groups[2]).toMatchObject({ near: true });
  });
});

describe("a block on the day map", () => {
  it("is one numbered stop where the route meets it; its other places are unnumbered shop pins off the route", () => {
    const stops = [
      { title: "Lunch", time: "11:30", ref: "sh-dumpling" },
      { title: "Shopping · Anfu Road area", time: "13:00", end: "18:00", kind: "shopping", ref: "sh-anfu-road", refs: ANFU },
      { title: "Dinner", time: "19:00", ref: "sh-haus-nowhere" },
    ];
    const { pins, lines } = dayMap(stops, index);
    const numbered = pins.filter((p) => p.number !== undefined);
    expect(numbered.map((p) => [p.id, p.number])).toEqual([
      ["stop-0", 1],
      ["stop-1", 2],
      ["stop-2", 3],
    ]);
    const block = pins.find((p) => p.id === "stop-1")!;
    expect(block).toMatchObject({ itemId: "sh-wiggle-wiggle-anfu", sublabel: "13:00–18:00", color: "var(--cat-shop)" });
    const places = pins.filter((p) => p.id.startsWith("place-1-"));
    expect(places.map((p) => p.itemId)).toEqual(["sh-tagi", "sh-jellycat-looknow", "sh-wukang-mansion-souvenirs"]);
    expect(places.every((p) => p.number === undefined && p.color === "var(--cat-shop)" && p.icon === "shop")).toBe(true);
    // The route: lunch → the block's first place → dinner. Never through the other places.
    const route = lines.filter((l) => l.id.startsWith("day-path-")).map((l) => l.coordinates);
    expect(route).toEqual([
      [
        [LUNCH.lng, LUNCH.lat],
        [block.lng, block.lat],
      ],
      [
        [block.lng, block.lat],
        [SHOPS["sh-haus-nowhere"].lng, SHOPS["sh-haus-nowhere"].lat],
      ],
    ]);
  });

  it("a block with no place on the map is listed as not on the map", () => {
    const { unplotted } = dayMap([{ title: "Shops", time: "13:00", end: "15:00", refs: ["nowhere"] }], index);
    expect(unplotted).toEqual([{ k: 0, n: 1, name: "Shops" }]);
  });
});

describe("How long", () => {
  it("turns a choice into an end", () => {
    expect(endFor({ kind: "rec" }, "14:00", 120)).toBe("16:00");
    expect(endFor({ kind: "rec" }, "14:00")).toBe(""); // no recommended length: no set end
    expect(endFor({ kind: "min", min: 90 }, "14:00")).toBe("15:30");
    expect(endFor({ kind: "until", end: "17:10" }, "14:00")).toBe("17:10");
    expect(endFor({ kind: "none" }, "14:00")).toBe("");
    expect(endFor({ kind: "min", min: 60 }, undefined)).toBeUndefined();
  });
  it("starts on the stop's own length: the recommended one, a quick one, or Until", () => {
    expect(initialLength("14:00", "16:00", 120)).toEqual({ kind: "rec" });
    expect(initialLength("14:00", "15:30")).toEqual({ kind: "min", min: 90 });
    expect(initialLength("14:00", "15:10")).toEqual({ kind: "until", end: "15:10" });
    expect(initialLength("14:00", undefined, 45)).toEqual({ kind: "rec" });
    expect(initialLength("14:00", undefined)).toEqual({ kind: "none" });
    expect(initialLength("13:00", undefined, undefined, true)).toEqual({ kind: "min", min: 120 });
  });
});
