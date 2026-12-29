import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { buildCities } from "./items";
import { sleepDates, tripJourney } from "./trip-journey";

const dest = (id: string, name_en: string, lat: number, lng: number) => ({ id: `dest-${id}`, status: "chosen", name_en, lat, lng });
const row = (id: string, city: string) => ({ id, city, status: "chosen", name_en: id });
const flight = (id: string, date: string, from_city: string, to_city: string, to: [number, number]) => ({
  id,
  status: "chosen",
  kind: "flight",
  travelers: "all",
  date,
  from_city,
  to_city,
  from_lat: -43.49,
  from_lng: 172.53,
  to_lat: to[1],
  to_lng: to[0],
});

// The plan's shape: Lisbon, two nights in Porto by way of Millbrook and Sintra, a day at Mount Test,
// back to Lisbon, then the flight to Midhaven, Hillfield (Stonebridge) and a night in Faraway.
const content = {
  destinations: [
    dest("lisbon", "Lisbon", -43.53, 172.63),
    dest("millbrook", "Millbrook", -44.09, 171.24),
    dest("sintra", "Lake Sintra", -44.0, 170.48),
    dest("porto", "Porto", -44.26, 170.1),
    dest("mount-test", "Mount Test", -43.73, 170.1),
    dest("stonebridge", "Stonebridge", -37.89, 175.47),
    dest("faraway", "Faraway", -36.85, 174.76),
  ],
  hotels: [row("ch-motel", "Lisbon"), row("tw-house", "Porto"), row("ak-hotel", "Faraway")],
  restaurants: [row("gr-lunch", "millbrook"), row("tk-cafe", "sintra"), row("mc-cafe", "mount-test"), row("hb-cafe", "stonebridge")],
  experiences: [],
  shopping: [],
  places: [],
  transport: [flight("tr-mel-chc", "2027-02-09", "faraway", "lisbon", [172.53, -43.49]), flight("tr-chc-hlz", "2027-02-13", "lisbon", "midhaven", [175.33, -37.87])],
  days: [
    { date: "2027-02-09", city: "lisbon", overnight: "ch-motel", stops: [{ ref: "tr-mel-chc" }, { ref: "ch-motel" }] },
    { date: "2027-02-10", city: "porto", overnight: "tw-house", stops: [{ ref: "gr-lunch" }, { ref: "tk-cafe" }, { ref: "tw-house" }] },
    { date: "2027-02-11", city: "mount-test", overnight: "tw-house", stops: [{ ref: "mc-cafe" }] },
    { date: "2027-02-12", city: "lisbon", overnight: "ch-motel", stops: [{ ref: "tk-cafe" }, { ref: "gr-lunch" }, { ref: "ch-motel" }] },
    { date: "2027-02-13", city: "stonebridge", overnight: "ak-hotel", stops: [{ ref: "tr-chc-hlz" }, { ref: "hb-cafe" }, { ref: "ak-hotel" }] },
    { date: "2027-02-14", city: "faraway", stops: [] },
  ],
} as unknown as ContentBundle;

describe("tripJourney", () => {
  const j = tripJourney(content, buildCities(content));

  it("numbers only the places we sleep, by first night", () => {
    expect(j.sleeps.map((s) => [s.sleep!.number, s.name, s.sleep!.nights])).toEqual([
      [1, "Lisbon", 2],
      [2, "Porto", 2],
      [3, "Faraway", 1],
    ]);
  });

  it("every other place once, in travel order, with where the flight lands", () => {
    expect(j.passes.map((p) => p.name)).toEqual(["Millbrook", "Lake Sintra", "Mount Test", "Stonebridge", "Midhaven"]);
    expect(j.passes.find((p) => p.slug === "midhaven")).toMatchObject({ lng: 175.33, lat: -37.87 });
  });

  it("draws one continuous line: the drives joined, the flight north on its own, then on to Faraway", () => {
    expect(j.paths.map((p) => p.mode)).toEqual(["drive", "flight", "drive"]);
    const [south, fly, north] = j.paths;
    // Lisbon → Millbrook → Sintra → Porto → Mount Test → Porto → Sintra → Millbrook → Lisbon
    expect(south.points).toHaveLength(9);
    expect(south.points[0]).toEqual(south.points.at(-1));
    // The flight starts where the drives end and lands where the next drive starts.
    expect(fly.points[0]).toEqual(south.points.at(-1));
    expect(north.points[0]).toEqual(fly.points.at(-1));
    expect(north.points.at(-1)).toEqual([174.76, -36.85]);
  });
});

describe("sleepDates", () => {
  it("one stay as a range, two stays by their nights", () => {
    expect(sleepDates([{ city: "porto", checkIn: "2027-02-10", checkOut: "2027-02-12", nights: 2 }])).toBe("10–12 Feb");
    expect(
      sleepDates([
        { city: "lisbon", checkIn: "2027-02-09", checkOut: "2027-02-10", nights: 1 },
        { city: "lisbon", checkIn: "2027-02-12", checkOut: "2027-02-13", nights: 1 },
      ]),
    ).toBe("9 and 12 Feb");
  });
});

describe("the family's journey", () => {
  it("picks up Millbrook as soon as a stop there points at something in the family plan", () => {
    // Family get only decided items, so a Millbrook stop without a ref (lunch not decided yet) places nothing there…
    const unref = { ...content, days: content.days.map((d) => ({ ...d, stops: d.stops.map((s) => (s.ref === "gr-lunch" ? { title: "Lunch in Millbrook" } : s)) })) } as ContentBundle;
    expect(tripJourney(unref, buildCities(unref)).passes.map((p) => p.slug)).not.toContain("millbrook");
    // …and once the lunch is part of their plan, Millbrook is on the map, in travel order.
    expect(tripJourney(content, buildCities(content)).passes.map((p) => p.slug).slice(0, 2)).toEqual(["millbrook", "sintra"]);
  });
});
