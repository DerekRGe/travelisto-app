// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pinsSeen = vi.hoisted(() => ({ value: [] as { id: string; href?: string }[] }));
type Seen = { lines?: { id: string; coordinates: [number, number][]; dashed?: boolean }[]; pulses?: { id: string; coordinates: [number, number][]; at?: [number, number] }[]; camera?: { key: string; bounds: [number, number][] } | null };
const mapSeen = vi.hoisted(() => ({ value: {} as Seen }));
const role = vi.hoisted(() => ({ family: true }));
const data = {
  destinations: [{ id: "dest-harbourtown", name_en: "Harbourtown", status: "chosen", order: 1, lat: -43.53, lng: 172.64 }],
  hotels: [],
  restaurants: [{ id: "r-duck", name_en: "Duck", city: "harbourtown", status: "chosen", lat: -43.53, lng: 172.64 }, { id: "r-spare", name_en: "Spare", city: "harbourtown", status: "chosen", lat: -43.53, lng: 172.64 }],
  shopping: [],
  experiences: [],
  transport: [],
  places: [{ id: "p-air", name_en: "Airport", city: "harbourtown", kind: "airport", lat: -43.49, lng: 172.53 }],
  images: {},
  days: [{ date: "2027-02-10", city: "harbourtown", title: "Food", overnight: "h", stops: [{ title: "Duck", ref: "r-duck" }] }],
} satisfies ContentData;
vi.mock("@/lib/content", () => ({ useContent: () => ({ data, status: "ready", reload: vi.fn() } satisfies ContentResult) } satisfies ContentMock));
const people = () => ({ isFamily: role.family, isTraveler: !role.family, readOnly: false, stopOrders: new Map(), stopEdits: [], stopOutcomes: new Map() } satisfies PeopleData);
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => people(), usePeople: () => people() } satisfies PeopleMock));
vi.mock("@/components/explore/ViewToggle", () => ({ useMedia: () => false }));
vi.mock("@/components/Map", () => ({
  MapSkeleton: () => null,
  TripMap: ({ pins, lines, pulses, camera }: { pins: { id: string; href?: string }[] } & Seen) => {
    pinsSeen.value = pins;
    mapSeen.value = { lines, pulses, camera };
    return null;
  },
}));

// The world's airport table, as its lazy chunk: counted, so a test can tell whether the page fetched it.
const tableLoads = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/lib/airports.data.json", () => {
  tableLoads.n++;
  return {
    default: {
      zones: ["Europe/Lisbon", "America/Toronto", "Asia/Tokyo"],
      airports: { LIS: [38.781, -9.136, "Lisbon", 0], YYZ: [43.676, -79.629, "Toronto", 1], NRT: [35.769, 140.389, "Narita", 2] },
    },
  };
});

import MapPage from "./MapPage";
import { inFarEastZone } from "../test/trip-settings";
import type { ContentData, ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

// Faraway keeps the Atlantic zone (UTC-1) the old fixture trip gave it, which the flight times below are written for.
inFarEastZone({ cityZones: { faraway: "Atlantic/Azores" } });

const show = (url = "/map") =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <MapPage />
    </MemoryRouter>,
  );
const hrefs = () => {
  show();
  return Object.fromEntries(pinsSeen.value.map((p) => [p.id, p.href]));
};

describe("MapPage details links", () => {
  beforeEach(() => {
    role.family = true;
  });
  it("sends family to the itinerary", () => {
    expect(hrefs()).toEqual({ "r-duck": "/itinerary/2027-02-10#stop-r-duck", "r-spare": "/itinerary#harbourtown", "p-air": "/itinerary#harbourtown" });
  });
  it("keeps travelers on the feature pages", () => {
    role.family = false;
    expect(hrefs()).toEqual({ "r-duck": "/food#r-duck", "r-spare": "/food#r-spare", "p-air": "/destinations/harbourtown#p-air" });
  });
});

describe("MapPage after the trip", () => {
  const maybe = { id: "r-maybe", name_en: "Maybe", city: "harbourtown", status: "shortlisted", lat: -43.54, lng: 172.65 };
  const at = (date: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${date}T04:00:00Z`));
  };
  beforeEach(() => {
    data.restaurants.push(maybe as never);
  });
  afterEach(() => {
    data.restaurants.pop();
    vi.useRealTimers();
  });
  it("shows family only the places that were chosen, not the options", () => {
    role.family = true;
    at("2027-02-18");
    expect(Object.keys(hrefs())).not.toContain("r-maybe");
  });
  it("still shows family the options before it, and travelers always", () => {
    role.family = true;
    at("2027-02-11");
    expect(Object.keys(hrefs())).toContain("r-maybe");
    role.family = false;
    at("2027-02-18");
    expect(Object.keys(hrefs())).toContain("r-maybe");
  });
});

describe("MapPage on a day", () => {
  const ids = () => pinsSeen.value.map((p) => p.id);
  beforeEach(() => {
    role.family = false;
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("opens travelers on today during the trip: the day's stop, numbered, and no overlay yet", () => {
    vi.setSystemTime(new Date("2027-02-09T23:00:00Z"));
    show();
    expect(ids()).toEqual(["stop-0"]);
    expect((screen.getByRole("combobox", { name: "Show on the map" }) as HTMLSelectElement).value).toBe("2027-02-10");
  });

  it("lays Food over the day: the city's other restaurants, outlined, and never the day's own stop", () => {
    vi.setSystemTime(new Date("2027-02-18T04:00:00Z"));
    show("/map?date=2027-02-10&layers=food");
    expect(ids()).toEqual(["r-spare", "stop-0"]);
    expect(pinsSeen.value[0]).toMatchObject({ look: "outline", color: "var(--cat-food)" });
    expect(screen.getByRole("button", { name: /Food/, pressed: true })).toBeTruthy();
  });

  it("goes back to the whole trip with date=trip, and the old scope links still work", () => {
    vi.setSystemTime(new Date("2027-02-09T23:00:00Z"));
    show("/map?date=trip");
    expect(ids()).toContain("p-air");
    cleanup();
    show("/map?scope=trip");
    expect(ids()).toContain("p-air");
  });

  it("has one control for what it shows, and lists the whole trip city by city, saying what each row is (S-F15, S-F16)", () => {
    vi.setSystemTime(new Date("2026-11-28T04:00:00Z"));
    data.destinations.push({ id: "dest-ridgeview", name_en: "Ridgeview", status: "chosen", order: 2, lat: -43.9, lng: 171.7 });
    data.restaurants.push({ id: "r-ridge", name_en: "Ridge Kitchen", city: "ridgeview", status: "chosen", lat: -43.9, lng: 171.7 });
    try {
      show();
      // Whole trip, a place, or a day: one select, and no second "Whole trip" among chips.
      const scope = screen.getByRole("combobox", { name: "Show on the map" }) as HTMLSelectElement;
      expect(scope.value).toBe("trip");
      const groups = [...scope.querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]);
      expect(groups).toEqual([
        ["Places", [expect.stringMatching(/Harbourtown$/), expect.stringMatching(/Ridgeview$/)]],
        ["Days", [expect.stringMatching(/10 Feb/)]],
      ]);
      expect(screen.getAllByText("Whole trip")).toHaveLength(1);
      // The list: a heading per place in route order; each row says its kind in words, then its status.
      const list = screen.getByRole("region", { name: "On the map" });
      const places = within(list).getAllByRole("region");
      expect(places.map((p) => p.getAttribute("aria-label"))).toEqual(["Harbourtown", "Ridgeview"]);
      expect(within(places[0]).getAllByRole("button", { expanded: false }).map((r) => r.textContent)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^Duck.*Food · Chosen/), expect.stringMatching(/^Airport.*Airport/)]),
      );
      expect(within(places[1]).getByRole("button", { expanded: false })).toHaveTextContent(/Ridge Kitchen.*Food · Chosen/);
    } finally {
      data.destinations.pop();
      data.restaurants.pop();
    }
  });

  it("lists what is plotted under the map, nearest to the day's stops first", () => {
    vi.setSystemTime(new Date("2027-02-18T04:00:00Z"));
    show("/map?date=2027-02-10&layers=food");
    const list = screen.getByRole("region", { name: /Near the plan/ });
    const rows = within(list).getAllByRole("button", { expanded: false });
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/^1Duck.*Stop 1/), expect.stringMatching(/^Spare.*Chosen/)]);
  });
});

describe("MapPage: the flights there and back on the whole trip", () => {
  // From Faraway, across the Pacific, to Harbourtown's airport: leaves 10:00 on the 15th (Faraway time), lands 06:00 on the 16th (trip time).
  const flight = {
    id: "fl-out",
    status: "chosen",
    kind: "flight",
    travelers: "all",
    date: "2027-02-08",
    arrive_date: "2027-02-09",
    depart_time: "10:00",
    arrive_time: "06:00",
    from_city: "faraway",
    to_city: "harbourtown",
    from_lat: 33.9,
    from_lng: -118.4,
    to_lat: -43.49,
    to_lng: 172.53,
  };
  const ids = () => pinsSeen.value.map((p) => p.id);
  const lngs = () => mapSeen.value.camera?.bounds.map((p) => p[0]) ?? [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    (data.transport as unknown[]).push(flight);
  });
  afterEach(() => {
    data.transport.pop();
    vi.useRealTimers();
    cleanup();
  });

  it("draws the flight as a dashed line, marks and names where it leaves from, and frames it for family", () => {
    role.family = true;
    vi.setSystemTime(new Date("2027-02-03T04:00:00Z"));
    show();
    expect(mapSeen.value.lines?.map((l) => [l.id, l.dashed])).toEqual([["journey-fl-out", true]]);
    expect(pinsSeen.value.find((p) => p.id === "journey-faraway")).toMatchObject({ label: "Faraway", sublabel: "Flights leave from here" });
    // Across the Pacific beside the trip, not round the world: Faraway sits east of the date line, at 241.6.
    expect(Math.max(...lngs())).toBeCloseTo(241.6, 1);
    expect(Math.min(...lngs())).toBeGreaterThan(170);
    // Not in the air yet: no pulse, no line under the map. And Faraway is not a row in the list.
    expect(mapSeen.value.pulses).toEqual([]);
    expect(screen.queryByTestId("map-in-air")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Faraway/ })).toBeNull();
  });

  it("keeps the travelers' whole-trip map framed on the route, the flight drawn off it", () => {
    role.family = false;
    vi.setSystemTime(new Date("2027-02-03T04:00:00Z"));
    show("/map?date=trip");
    expect(ids()).toContain("journey-faraway");
    expect(mapSeen.value.lines).toHaveLength(1);
    expect(Math.max(...lngs())).toBeLessThan(180);
  });

  it("pulses along the flight while it is under way, and says so in words", () => {
    role.family = true;
    // Leaves 10:00 Faraway time (its Atlantic zone, UTC-1: 11:00 UTC), lands 06:00 trip time on the 16th (17:00 UTC).
    vi.setSystemTime(new Date("2027-02-08T12:00:00Z"));
    show();
    const [pulse] = mapSeen.value.pulses ?? [];
    expect(pulse).toMatchObject({ id: "fl-out" });
    expect(pulse.coordinates).toEqual(mapSeen.value.lines?.[0].coordinates);
    // The estimated position: somewhere along the way, between the two ends.
    expect(pulse.at![0]).toBeGreaterThan(172.53);
    expect(pulse.at![0]).toBeLessThan(241.6);
    expect(screen.getByTestId("map-in-air")).toHaveTextContent("Everyone: Flying from Faraway to Harbourtown");
  });

  it("shows no flights on a day map", () => {
    role.family = true;
    vi.setSystemTime(new Date("2027-02-08T12:00:00Z"));
    show("/map?date=2027-02-10");
    expect(ids().some((id) => id.startsWith("journey-"))).toBe(false);
    expect(mapSeen.value.pulses).toEqual([]);
  });

  it("draws a trip whose only plottable things are its flights, never the empty map beside the in-the-air words", () => {
    const kept = { destinations: data.destinations, restaurants: data.restaurants, places: data.places };
    // The days stay: they name the trip's cities (the route that gives a flight's end its zone) and plot nothing themselves.
    Object.assign(data, { destinations: [], restaurants: [], places: [] });
    try {
      role.family = false;
      mapSeen.value = {};
      vi.setSystemTime(new Date("2027-02-08T12:00:00Z"));
      show();
      expect(screen.queryByText("Nothing on the map yet")).toBeNull();
      expect(mapSeen.value.lines?.map((l) => l.id)).toEqual(["journey-fl-out"]);
      expect(mapSeen.value.pulses).toHaveLength(1);
      expect(screen.getByTestId("map-in-air")).toHaveTextContent("Everyone: Flying from Faraway to Harbourtown");
      // With nothing else to frame, the flight is framed, on one side of the date line.
      expect(lngs().length).toBeGreaterThan(0);
      expect(Math.max(...lngs()) - Math.min(...lngs())).toBeLessThan(180);
    } finally {
      Object.assign(data, kept);
    }
  });
});

describe("MapPage: flights whose airports only the world's table knows", () => {
  // Home is a slug with no destination or coordinates, the plan has no airports, the place names carry no code: only the
  // segments name the airports (LIS, then YYZ and NRT), so the page needs the table to draw anything.
  const going = {
    id: "fl-going",
    status: "booked",
    kind: "flight",
    travelers: "all",
    date: "2027-02-06",
    depart_time: "07:15",
    from_city: "westhaven",
    to_city: "harbourtown",
    to_lat: -43.49,
    to_lng: 172.53,
    from_place: "Westhaven International Airport",
    to_place: "Harbourtown Airport",
    segments: "AC2097 LIS T1 07:15 → YYZ M 12:15; AC35 YYZ M 00:45 → NRT I 08:45 +2; VA324 NRT D 10:55 → TST 23:15",
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    (data.transport as unknown[]).push(going);
  });
  afterEach(() => {
    data.transport.pop();
    vi.useRealTimers();
    cleanup();
  });

  it("loads the table only then, and draws the flight through its connections, pulsing on the flight under way", async () => {
    // The earlier tests' flights placed every airport themselves: the table was never fetched for them.
    expect(tableLoads.n).toBe(0);
    role.family = true;
    // Over the Pacific between Toronto (left 00:45 on the 14th, 05:45 UTC) and Narita.
    vi.setSystemTime(new Date("2027-02-07T12:00:00Z"));
    show();
    await vi.waitFor(() => expect(mapSeen.value.lines?.map((l) => l.id)).toEqual(["journey-fl-going"]));
    expect(tableLoads.n).toBe(1);
    const byId = (id: string) => pinsSeen.value.find((p) => p.id === id) as { label?: string; sublabel?: string } | undefined;
    expect(byId("journey-westhaven")).toMatchObject({ label: "Lisbon", sublabel: "Flights leave from here" });
    expect(byId("journey-YYZ")?.label).toBe("Toronto");
    expect(byId("journey-NRT")?.label).toBe("Narita");
    expect(byId("journey-YYZ")?.sublabel).not.toBe("Flights leave from here");
    const [pulse] = mapSeen.value.pulses ?? [];
    expect(pulse).toMatchObject({ id: "fl-going" });
    // Only the Toronto-Narita flight's stretch of the line, not the whole leg.
    expect(pulse.coordinates.length).toBeLessThan(mapSeen.value.lines![0].coordinates.length);
    expect(screen.getByTestId("map-in-air")).toHaveTextContent("Everyone: Flying from Lisbon to Harbourtown");
  });

  it("frames the flight again when the table adds a connection to a flight it already drew", async () => {
    // Both ends placed by the leg itself: drawn straight at once, then through Toronto once the table is in.
    const placed = { ...going, id: "fl-placed", from_lat: 38.781, from_lng: -9.136, segments: "AC2097 LIS 07:15 → YYZ 12:15; AC35 YYZ 14:00 → TST 23:15 +1" };
    data.transport.pop();
    (data.transport as unknown[]).push(placed);
    role.family = true;
    vi.setSystemTime(new Date("2027-01-25T12:00:00Z"));
    show();
    // Toronto, kept beside the trip (refLng near 172): -79.629 + 360.
    const toronto = (pts: [number, number][] | undefined) => (pts ?? []).some(([lng]) => Math.abs(lng - 280.371) < 0.01);
    await vi.waitFor(() => expect(toronto(mapSeen.value.lines?.[0].coordinates)).toBe(true));
    expect(toronto(mapSeen.value.camera?.bounds)).toBe(true);
  });
});
