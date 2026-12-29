/** Blocks (src/shared/blocks.ts): the day-file shape, its checks, walkable groups, walking order and the default range. */
import { describe, expect, it } from "vitest";
import { fixtureDay, SHOPS } from "./__fixtures__/block-day";
import { clusters, dayBlocksOf, freeGap, nearbyFor, placeShop, stopTimeProblems, walkOrder } from "./blocks";

const lookup = (id: string) => SHOPS[id];
describe("a block in a day file", () => {
  it("parses: unquoted 13:00 and 18:00 come back as clock times, refs as a list", () => {
    const day = fixtureDay();
    const block = day.stops[1];
    expect(block).toMatchObject({ time: "13:00", end: "18:00", ref: "sh-anfu-road", kind: "shopping" });
    expect(block.refs).toHaveLength(4);
  });

  it("passes the build's checks", () => {
    expect(stopTimeProblems(fixtureDay().stops, lookup)).toEqual({ errors: [], warnings: [] });
  });

  it("an end must come after the start and needs one", () => {
    const { errors } = stopTimeProblems(
      [
        { title: "A", time: "14:00", end: "13:00" },
        { title: "B", end: "15:00" },
        { title: "C", time: "16:00", end: "4pm" },
      ],
      lookup,
    );
    expect(errors).toEqual([expect.stringMatching(/"A": ends at 13:00, not after its start 14:00/), expect.stringMatching(/"B": has an end but no start/), expect.stringMatching(/"C": end "4pm"/)]);
  });

  it("a stop with an end doesn't run into the next timed stop of its part of the day (detours and other groups aside)", () => {
    const stops = [
      { title: "Market", time: "14:00", end: "16:00" },
      { title: "Detour (optional)", time: "15:00" },
      { title: "Blair's flight", time: "15:30", group: "Blair" },
      { title: "Tea", time: "15:45" },
    ];
    expect(stopTimeProblems(stops, lookup).errors).toEqual([expect.stringMatching(/"Market": ends at 16:00, after the next stop "Tea" starts at 15:45/)]);
  });

  it("a block's places exist, aren't rejected, are listed once, and it has a start and an end", () => {
    const { errors } = stopTimeProblems(
      [
        { title: "Shops", time: "13:00", refs: ["sh-tagi", "sh-tagi", "sh-nope", "sh-gone"] },
        { title: "Empty", time: "19:00", end: "20:00", refs: [] },
      ],
      (id) => (id === "sh-gone" ? { status: "rejected" } : lookup(id)),
    );
    expect(errors).toEqual([
      expect.stringMatching(/"Shops": a block needs both time and end/),
      expect.stringMatching(/lists "sh-tagi" twice/),
      expect.stringMatching(/refs unknown id "sh-nope"/),
      expect.stringMatching(/refs "sh-gone", which is rejected/),
      expect.stringMatching(/"Empty": a block lists at least one place/),
    ]);
  });

  it("warns (doesn't fail) when a place is more than a walk from the others", () => {
    const r = stopTimeProblems([{ title: "Shops", time: "13:00", end: "18:00", refs: ["sh-tagi", "sh-jellycat-looknow", "sh-pop-mart"] }], lookup);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/"sh-pop-mart" is \d+\.\d km from the block's other places/)]);
  });
});

describe("walkable groups (single link, 800 m)", () => {
  it("finds Nanjing East Road, Wukang/Anfu Road and Huaihai Road from coordinates alone", () => {
    const items = Object.entries(SHOPS)
      .filter(([id]) => id !== "sh-dumpling")
      .map(([id, s]) => ({ id, ...s }));
    const groups = clusters(items).map((g) => g.map((x) => x.id).sort()).sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
    expect(groups).toEqual([
      ["sh-anfu-road", "sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "sh-wukang-mansion-souvenirs"],
      ["sh-adidas-nje800", "sh-miniso-land", "sh-pop-mart"],
      ["sh-hai550", "sh-haus-nowhere", "sh-tx-huaihai"],
    ]);
  });

  it("joins by a chain: A–B and B–C close, A–C not", () => {
    const g = clusters([
      { id: "a", lat: 31.2, lng: 121.4 },
      { id: "b", lat: 31.2, lng: 121.407 },
      { id: "c", lat: 31.2, lng: 121.414 },
      { id: "far", lat: 31.3, lng: 121.5 },
      { id: "nowhere" },
    ]);
    expect(g.map((x) => x.map((y) => y.id))).toEqual([["a", "b", "c"]]);
  });
});

describe("walking order", () => {
  const anfu = ["sh-tagi", "sh-wukang-mansion-souvenirs", "sh-wiggle-wiggle-anfu", "sh-jellycat-looknow"].map((id) => ({ id, ...SHOPS[id] }));

  it("goes nearest first from the stop before, then nearest each time; places without coordinates last", () => {
    const fromWukang = { lat: 31.2055, lng: 121.433 };
    expect(walkOrder([...anfu, { id: "unknown" }], fromWukang).map((x) => x.id)).toEqual(["sh-wukang-mansion-souvenirs", "sh-jellycat-looknow", "sh-tagi", "sh-wiggle-wiggle-anfu", "unknown"]);
  });

  it("from the other end it walks back the other way", () => {
    const fromEast = { lat: 31.2165, lng: 121.443 };
    expect(walkOrder(anfu, fromEast).map((x) => x.id)).toEqual(["sh-wiggle-wiggle-anfu", "sh-tagi", "sh-jellycat-looknow", "sh-wukang-mansion-souvenirs"]);
  });

  it("nearby: researched places within 800 m of any place of the block, not in it, nearest first", () => {
    const all = Object.entries(SHOPS).map(([id, s]) => ({ id, ...s }));
    const near = nearbyFor(all, anfu.slice(0, 2));
    expect(near.map((x) => x.item.id)).toEqual(["sh-wiggle-wiggle-anfu", "sh-jellycat-looknow", "sh-anfu-road"]);
    expect(near.every((x) => x.km <= 0.8)).toBe(true);
  });
});

describe("a new block's default range: the free gap between its neighbours", () => {
  it("from the end of the stop above to the start of the one below", () => {
    expect(freeGap({ time: "11:30", end: "12:45" }, { time: "19:00" })).toEqual({ start: "12:45", end: "19:00" });
  });
  it("an hour after a stop above that has no end", () => {
    expect(freeGap({ time: "11:30" }, { time: "18:00" })).toEqual({ start: "12:30", end: "18:00" });
  });
  it("three hours with nothing below, three hours before the stop below with nothing above, 13:00–17:00 with neither", () => {
    expect(freeGap({ time: "14:00", end: "15:00" })).toEqual({ start: "15:00", end: "18:00" });
    expect(freeGap(undefined, { time: "19:00" })).toEqual({ start: "16:00", end: "19:00" });
    expect(freeGap()).toEqual({ start: "13:00", end: "17:00" });
  });
  it("a gap under half an hour still gets two hours", () => {
    expect(freeGap({ time: "12:00", end: "13:00" }, { time: "13:15" })).toEqual({ start: "13:00", end: "15:00" });
  });
});

describe("placing a shop on a day", () => {
  const spot = (id: string, lat: number, lng: number) => ({ id, lat, lng });
  const shop = { ...spot("sh-new", 31.2, 121.4), name: "New shop" };
  // about 0.45 km and 0.55 km north of the shop, and 3 km away
  const spots: Record<string, ReturnType<typeof spot>> = { "sh-a": spot("sh-a", 31.2041, 121.4), "sh-b": spot("sh-b", 31.205, 121.4), "sh-far": spot("sh-far", 31.23, 121.4) };
  const lookup2 = (id: string) => spots[id];
  const planned = (key: string, refs: string[], more: Record<string, unknown> = {}) => ({ key, stop: { time: "13:00", end: "18:00", refs }, ...more });

  it("joins the nearest block with a place within 800 m", () => {
    const blocks = dayBlocksOf([planned("d~far", ["sh-far"]), planned("d~b", ["sh-b"]), planned("d~a", ["sh-a"])], lookup2);
    expect(placeShop(shop, blocks)).toEqual({ kind: "join", blockKey: "d~a" });
  });

  it("counts the block's anchor as part of it", () => {
    const blocks = dayBlocksOf([{ key: "d~x", stop: { time: "13:00", end: "18:00", ref: "sh-a", refs: ["sh-far"] } }], lookup2);
    expect(placeShop(shop, blocks)).toEqual({ kind: "join", blockKey: "d~x" });
  });

  it("ignores dropped and moved-away blocks, and stops that aren't blocks", () => {
    const blocks = dayBlocksOf([planned("d~a", ["sh-a"], { dropped: {} }), planned("d~b", ["sh-b"], { movedOut: {} }), { key: "d~l", stop: { time: "12:00", ref: "sh-a" } }], lookup2);
    expect(blocks).toEqual([]);
    expect(placeShop(shop, blocks, { above: { time: "11:30", end: "12:45" }, below: { time: "19:00" } })).toEqual({ kind: "new", start: "12:45", end: "19:00" });
  });

  it("starts a new block over the free gap when no block is within a walk", () => {
    const blocks = dayBlocksOf([planned("d~far", ["sh-far"])], lookup2);
    expect(placeShop(shop, blocks, { above: { time: "10:00" }, below: { time: "14:00" } })).toEqual({ kind: "new", start: "11:00", end: "14:00" });
    expect(placeShop(shop, blocks)).toEqual({ kind: "new", start: "13:00", end: "17:00" });
  });

  it("names a new block after the nearest street within a walk, or after the street itself", () => {
    const areas = [{ ...spot("st-far", 31.23, 121.4), name: "Far St" }, { ...spot("st-near", 31.203, 121.4), name: "Near St" }];
    expect(placeShop(shop, [], { areas })).toMatchObject({ kind: "new", area: { id: "st-near", name: "Near St", self: false } });
    expect(placeShop({ ...shop, isArea: true }, [], { areas })).toMatchObject({ area: { id: "sh-new", name: "New shop", self: true } });
    expect(placeShop(shop, [], { areas: [areas[0]] })).not.toHaveProperty("area");
  });

  it("a shop without coordinates can't be near a block: it starts one", () => {
    const blocks = dayBlocksOf([planned("d~a", ["sh-a"])], lookup2);
    expect(placeShop({ id: "sh-x", name: "X" }, blocks)).toMatchObject({ kind: "new" });
  });
});
