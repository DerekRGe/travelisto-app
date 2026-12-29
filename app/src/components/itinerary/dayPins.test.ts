import { describe, expect, it } from "vitest";
import type { IndexedItem } from "@/lib/items";
import { dayMap } from "./dayPins";

const item = (id: string, lat?: number, lng?: number) => ({ id, lat, lng, name_local: "\u5929\u575b", kind: "place", href: `/places#${id}` }) as unknown as IndexedItem;

describe("dayMap pins", () => {
  it("points each pin at its item so the map card finds the address", () => {
    const index = new Map([["pl-temple", item("pl-temple", 39.88, 116.41)], ["pl-nocoord", item("pl-nocoord")]]);
    const { pins, lines } = dayMap(
      [
        { title: "Temple of Heaven", time: "09:00", ref: "pl-temple" },
        { title: "Lunch" },
        { title: "No coordinates", ref: "pl-nocoord" },
        { title: "Unknown", ref: "missing" },
      ],
      index,
    );
    expect(pins).toHaveLength(1);
    expect(pins[0]).toMatchObject({ id: "stop-0", itemId: "pl-temple", number: 1, labelLocal: "\u5929\u575b" });
    expect(lines).toEqual([]);
  });
});

const leg = (id: string, kind: string, from: [number, number], to: [number, number], to_place: string) =>
  ({ id, kind: "transport", lat: from[1], lng: from[0], href: `/transport#${id}`, name_en: id, item: { kind, from_lng: from[0], from_lat: from[1], to_lng: to[0], to_lat: to[1], to_place, to_city: "x" } }) as unknown as IndexedItem;

describe("dayMap", () => {
  // The arrival day: Alex YXE → YVR → PEK; Blair and Casey MEL → PEK, then a taxi to the hotel.
  const YXE: [number, number] = [-106.6997, 52.1708];
  const YVR: [number, number] = [-123.1792, 49.1947];
  const PEK: [number, number] = [116.6031, 40.0799];
  const MEL: [number, number] = [144.841, -37.669];
  const HOTEL: [number, number] = [116.417, 39.944];
  const index = new Map([
    ["a", leg("a", "flight", YXE, YVR, "Testport YVR")],
    ["b", leg("b", "flight", YVR, PEK, "Lisbon Capital PEK T3 \u5317\u4eac\u9996\u90fd\u56fd\u9645\u673a\u573a3\u53f7\u822a\u7ad9\u697c")],
    ["c", leg("c", "flight", MEL, PEK, "Lisbon Capital PEK T3")],
    ["d", leg("d", "transfer", PEK, HOTEL, "Peking Yard hotel")],
  ]);
  const stops = ["a", "b", "c", "d"].map((ref) => ({ title: ref, ref }));
  const hotel = { id: "hotel", lat: HOTEL[1], lng: HOTEL[0], label: "Peking Yard" };
  const { pins, lines } = dayMap(stops, index, [hotel]);

  it("draws each leg from its origin to its destination, never joining separate journeys", () => {
    expect(lines.map((l) => l.id)).toEqual(["leg-0", "leg-1", "leg-2", "leg-3"]);
    expect(lines.some((l) => l.dashed)).toBe(false);
    const melPek = lines.find((l) => l.id === "leg-2")!.coordinates;
    expect(melPek[0]).toEqual(MEL);
    expect(melPek.at(-1)![0]).toBeCloseTo(PEK[0], 3);
  });

  it("crosses the Pacific: Testport to Lisbon stays east of Asia, and pins sit on the same side", () => {
    const yvrPek = lines.find((l) => l.id === "leg-1")!.coordinates;
    const lngs = yvrPek.map((c) => c[0]);
    expect(Math.min(...lngs)).toBeGreaterThan(100);
    expect(Math.max(...lngs)).toBeLessThan(250);
    expect(yvrPek[0][0]).toBeCloseTo(YVR[0] + 360, 3);
    expect(pins.find((p) => p.id === "stop-1")!.lng).toBeCloseTo(YVR[0] + 360, 3);
    // Great circle: north over the Pacific (Alaska side), not south of the straight line.
    expect(Math.max(...yvrPek.map((c) => c[1]))).toBeGreaterThan(55);
  });

  it("adds one arrival pin per new place, not on top of a stop or the hotel", () => {
    // YVR has Alex's next flight, PEK has the taxi and the hotel has its own pin.
    expect(pins.filter((p) => p.id.startsWith("arrive"))).toEqual([]);
    const alex = dayMap(stops.slice(0, 2), index).pins;
    expect(alex.filter((p) => p.id.startsWith("arrive")).map((p) => [p.id, p.label, p.icon])).toEqual([["arrive-1", "Lisbon Capital PEK T3", "airport"]]);
  });

  it("pins a leg with no known start where it arrives, leaving from the day's last stop", () => {
    const local = new Map([["pl-temple", item("pl-temple", 31.23, 121.47)], ["metro", { ...leg("metro", "metro", [0, 0], [121.66, 31.15], "Disney station"), lat: undefined, lng: undefined, item: { kind: "metro", to_lng: 121.66, to_lat: 31.15 } } as unknown as IndexedItem]]);
    const { pins, lines } = dayMap([{ title: "Bund", ref: "pl-temple" }, { title: "Metro to Disney", ref: "metro" }], local);
    expect(pins.map((p) => [p.id, p.lng])).toEqual([["stop-0", 121.47], ["stop-1", 121.66]]);
    expect(lines).toEqual([expect.objectContaining({ id: "leg-1", coordinates: [[121.47, 31.23], [121.66, 31.15]] })]);
  });

  it("links nearby stops with the day's path (solid, like the timeline's line)", () => {
    const local = new Map([["pl-temple", item("pl-temple", 39.88, 116.41)], ["pl-lama", item("pl-lama", 39.947, 116.417)]]);
    const { lines } = dayMap([{ title: "Temple", ref: "pl-temple" }, { title: "Lama", ref: "pl-lama" }], local);
    expect(lines).toEqual([expect.objectContaining({ id: "day-path-1", coordinates: [[116.41, 39.88], [116.417, 39.947]] })]);
    expect(lines[0].dashed).toBeFalsy();
  });
});

describe("dayMap on a planned day", () => {
  const at = (id: string, kind: IndexedItem["kind"], lat: number, lng: number, extra: object = {}) =>
    ({ id, kind, lat, lng, name_en: id, href: `/x#${id}`, item: { id, ...extra } }) as unknown as IndexedItem;
  const index = new Map(
    [
      at("garden", "experience", 31.227, 121.492, { kind: "sight" }),
      at("dumplings", "restaurant", 31.229, 121.488),
      at("tea", "shop", 31.23, 121.47),
      at("bund", "place", 31.24, 121.49, { kind: "area" }),
      at("nocoords", "restaurant", NaN, NaN),
    ].map((x) => [x.id, x.id === "nocoords" ? ({ ...x, lat: undefined, lng: undefined } as IndexedItem) : x]),
  );

  it("colours each stop by its category, not one accent", () => {
    const { pins } = dayMap([{ title: "Yu Garden", ref: "garden" }, { title: "Lunch", ref: "dumplings", kind: "meal" }, { title: "Tea", ref: "tea", kind: "shopping" }], index);
    expect(pins.map((p) => p.color)).toEqual(["var(--cat-sight)", "var(--cat-food)", "var(--cat-shop)"]);
    expect(pins.every((p) => p.look === undefined)).toBe(true);
  });

  it("an area where the meal happens is food", () => {
    const { pins } = dayMap([{ title: "Dinner on the Bund", ref: "bund", kind: "meal" }], index);
    expect(pins[0].color).toBe("var(--cat-food)");
  });

  it("hangs an optional stop off the route on a dashed branch; the route runs straight past it", () => {
    const { pins, lines } = dayMap(
      [
        { title: "Yu Garden", ref: "garden" },
        { title: "Tea shop (optional)", ref: "tea" },
        { title: "Lunch", ref: "dumplings" },
      ],
      index,
    );
    expect(pins.map((p) => [p.id, p.number, p.look ?? null, p.label])).toEqual([
      ["stop-0", 1, null, "Yu Garden"],
      ["stop-1", 2, "outline", "Tea shop"],
      ["stop-2", 3, null, "Lunch"],
    ]);
    const route = lines.filter((l) => !l.dashed);
    expect(route.map((l) => l.coordinates)).toEqual([[[121.492, 31.227], [121.488, 31.229]]]);
    expect(lines.filter((l) => l.dashed).map((l) => [l.id, l.coordinates])).toEqual([["detour-1", [[121.492, 31.227], [121.47, 31.23]]]]);
  });

  it("an optional stop first in the day hangs from the first stop on the route", () => {
    const { lines } = dayMap([{ title: "Tea", ref: "tea", optional: true }, { title: "Yu Garden", ref: "garden" }], index);
    expect(lines.map((l) => [l.id, l.dashed])).toEqual([["detour-0", true]]);
    expect(lines[0].coordinates).toEqual([[121.492, 31.227], [121.47, 31.23]]);
  });

  it("an optional stop marked Went joins the route", () => {
    const { pins, lines } = dayMap([{ title: "Yu Garden", ref: "garden" }, { title: "Tea", ref: "tea", optional: true, outcome: "done" }], index);
    expect(pins[1].look).toBeUndefined();
    expect(lines.map((l) => [l.id, !!l.dashed])).toEqual([["day-path-1", false]]);
  });

  it("leaves a skipped stop out of the route, faded and outlined, keeping its number", () => {
    const { pins, lines } = dayMap(
      [
        { title: "Yu Garden", ref: "garden" },
        { title: "Tea", ref: "tea", outcome: "skipped" },
        { title: "Lunch", ref: "dumplings" },
      ],
      index,
    );
    expect(pins[1]).toMatchObject({ number: 2, look: "outline", muted: true, showLabel: false });
    expect(lines.map((l) => l.coordinates)).toEqual([[[121.492, 31.227], [121.488, 31.229]]]);
  });

  it("lists the stops it can't place with the timeline's numbers, and dropped stops take no number", () => {
    const { pins, unplotted } = dayMap(
      [
        { title: "Yu Garden", ref: "garden" },
        { title: "Old lunch", ref: "dumplings", ghost: true },
        { title: "Coffee somewhere (bring cash)" },
        { title: "Noodles", ref: "nocoords" },
        { title: "Tea", ref: "tea" },
      ],
      index,
    );
    expect(pins.map((p) => [p.id, p.number])).toEqual([
      ["stop-0", 1],
      ["stop-4", 4],
    ]);
    expect(unplotted).toEqual([
      { k: 2, n: 2, name: "Coffee somewhere" },
      { k: 3, n: 3, name: "Noodles" },
    ]);
  });
});

describe("dayMap on a driving day", () => {
  const at = (id: string, lat: number, lng: number) => ({ id, kind: "experience", lat, lng, name_en: id, href: `/x#${id}`, item: { id } }) as unknown as IndexedItem;
  const car = (id: string, from: [number, number], to: [number, number], extra: object = {}) =>
    ({ id, kind: "transport", href: `/transport#${id}`, name_en: id, item: { id, kind: "car", from_lng: from[0], from_lat: from[1], to_lng: to[0], to_lat: to[1], to_place: id, to_city: "x", ...extra } }) as unknown as IndexedItem;
  const MOTEL: [number, number] = [172.6193, -43.5393];
  const LUNCH: [number, number] = [171.2456, -44.0922];
  const CHURCH: [number, number] = [170.4825, -44.0033];
  const HOUSE: [number, number] = [170.087, -44.2463];
  const AIRPORT: [number, number] = [172.532, -43.4894];
  const index = new Map([
    ["drive", car("drive", MOTEL, HOUSE, { date: "2027-02-10", part_of: "hire" })],
    ["hire", car("hire", AIRPORT, AIRPORT, { date: "2027-02-09" })],
    ["lunch", at("lunch", LUNCH[1], LUNCH[0])],
    ["church", at("church", CHURCH[1], CHURCH[0])],
    ["house", { ...at("house", HOUSE[1], HOUSE[0]), kind: "hotel" } as IndexedItem],
    ["pub", at("pub", -44.2578, 170.101)],
  ]);

  it("runs a drive through the stops on the way, in order, and ends it where it arrives", () => {
    const { pins, lines } = dayMap(
      ["drive", "lunch", "church", "house", "pub"].map((ref) => ({ title: ref, ref })),
      index,
      [{ id: "hotel", itemId: "house", lat: HOUSE[1], lng: HOUSE[0], label: "The house" }],
      { date: "2027-02-10" },
    );
    expect(lines.find((l) => l.id === "leg-0")!.coordinates).toEqual([MOTEL, LUNCH, CHURCH, HOUSE]);
    expect(lines.filter((l) => l.id.startsWith("leg-"))).toHaveLength(1);
    expect(lines.find((l) => l.id === "day-path-4")).toBeDefined();
    expect(pins.map((p) => p.number ?? p.id)).toEqual([1, 2, 3, 4, 5]); // the night's hotel is a stop already: no second pin, no landing pin
  });

  it("a drive named on the stop it leads to (travel_ref) is a line, never a pin or a number", () => {
    const { pins, lines } = dayMap(
      [{ title: "lunch", ref: "lunch", travel_ref: "drive" }, ...["church", "house", "pub"].map((ref) => ({ title: ref, ref }))],
      index,
      [],
      { date: "2027-02-10" },
    );
    expect(pins.map((p) => [p.number, p.itemId ?? p.id])).toEqual([
      [1, "lunch"],
      [2, "church"],
      [3, "house"],
      [4, "pub"],
      // Where the drive leaves from (the motel) isn't a stop: an unnumbered start point, so the line starts at a point.
      [undefined, "start-travel-0"],
    ]);
    expect(pins.at(-1)!.label).toMatch(/^Start/);
    expect(lines.find((l) => l.id === "travel-0")!.coordinates).toEqual([MOTEL, LUNCH, CHURCH, HOUSE]);
    expect(lines.map((l) => l.id)).toEqual(["travel-0", "day-path-3"]);
  });

  it("the drive is still drawn when the stop it leads to is dropped or skipped", () => {
    const dropped = dayMap([{ title: "lunch", ref: "lunch", travel_ref: "drive", ghost: true }, { title: "church", ref: "church" }, { title: "house", ref: "house" }], index);
    expect(dropped.lines.find((l) => l.id === "travel-0")!.coordinates).toEqual([MOTEL, CHURCH, HOUSE]);
    expect(dropped.pins.map((p) => p.number ?? p.id)).toEqual([1, 2, "start-travel-0"]);
    const skipped = dayMap([{ title: "lunch", ref: "lunch", travel_ref: "drive", outcome: "skipped" }, { title: "house", ref: "house" }], index);
    expect(skipped.lines.find((l) => l.id === "travel-0")!.coordinates).toEqual([MOTEL, HOUSE]);
  });

  it("a ride to the airport ends where the flight leaves, and the flight is its own stop", () => {
    const HOTEL: [number, number] = [174.7706, -36.848];
    const AKL: [number, number] = [174.785, -37.0082];
    const MEL: [number, number] = [144.841, -37.669];
    const local = new Map([
      ["pullman", at("pullman", HOTEL[1], HOTEL[0])],
      ["ride", { ...car("ride", HOTEL, AKL), item: { id: "ride", kind: "transfer", from_lng: HOTEL[0], from_lat: HOTEL[1], to_lng: AKL[0], to_lat: AKL[1], to_place: "Faraway Airport", to_city: "faraway" } } as unknown as IndexedItem],
      ["flight", { ...car("flight", AKL, MEL), item: { id: "flight", kind: "flight", from_lng: AKL[0], from_lat: AKL[1], to_lng: MEL[0], to_lat: MEL[1], to_place: "Faraway", to_city: "faraway" } } as unknown as IndexedItem],
    ]);
    const { pins, lines } = dayMap([{ title: "Bags", ref: "pullman" }, { title: "Fly home", ref: "flight", travel_ref: "ride" }], local);
    expect(pins.filter((p) => p.number).map((p) => [p.number, p.lng])).toEqual([
      [1, HOTEL[0]],
      [2, AKL[0]],
    ]);
    expect(lines.map((l) => l.id)).toEqual(["travel-1", "leg-1"]);
    expect(lines[0].coordinates).toEqual([HOTEL, AKL]);
  });

  it("a travel_ref naming a hire or a flight draws nothing extra", () => {
    const { lines } = dayMap([{ title: "lunch", ref: "lunch", travel_ref: "hire" }, { title: "church", ref: "church" }], index);
    expect(lines.some((l) => l.id.startsWith("travel-"))).toBe(false);
  });

  it("puts a car hire's return where it's returned, not on a line to its pick-up", () => {
    const { pins, lines } = dayMap([{ title: "Return the car", ref: "hire" }], index, [], { date: "2027-02-13" });
    expect(pins[0]).toMatchObject({ lng: AIRPORT[0], lat: AIRPORT[1] });
    expect(lines).toEqual([]);
  });

  it("a one-way hire is picked up where the day is and returned at its drop-off", () => {
    const AKL: [number, number] = [174.7555, -36.8483];
    const HLZ: [number, number] = [175.332, -37.8667];
    const local = new Map([
      ["oneway", car("oneway", HLZ, AKL, { date: "2027-02-13" })],
      ["onward", car("onward", [175.683, -37.8721], [174.7706, -36.848], { date: "2027-02-13", part_of: "oneway" })],
      ["gardens", at("gardens", -37.805, 175.301)],
      ["hotel", at("hotel", -36.848, 174.7706)],
    ]);
    const { pins, lines } = dayMap(["oneway", "gardens", "onward", "hotel", "oneway"].map((ref) => ({ title: ref, ref })), local, [], { date: "2027-02-13" });
    expect(pins.filter((p) => p.number).map((p) => [p.number, p.lng])).toEqual([
      [1, HLZ[0]],
      [2, 175.301],
      [3, 175.683],
      [4, 174.7706],
      [5, AKL[0]],
    ]);
    expect(lines.map((l) => l.id)).toEqual(["day-path-1", "day-path-2", "leg-2", "day-path-4"]);
  });
});
