import { describe, expect, it } from "vitest";
import { destinationDrift, journeyLegs, passedThrough, sleepStops, tripRoute, type StayDay } from "./stays";

// The plan's shape: Lisbon on the first night, two nights in Porto (lunch in Millbrook and Sintra on the way,
// a day trip to Mount Test), back to Lisbon for a night, then north to Faraway via Hillfield.
const CITY: Record<string, string> = {
  "ch-motel": "Lisbon",
  "ch-market": "lisbon",
  "gr-lunch": "millbrook",
  "tk-church": "sintra",
  "tw-house": "Porto",
  "tw-pub": "porto",
  "mc-walk": "mount-test",
  "hb-tour": "stonebridge",
  "ak-hotel": "Faraway",
  "ak-museum": "faraway",
  "dest-millbrook": "millbrook",
};
const cityOf = (id: string) => CITY[id];
const days: StayDay[] = [
  { date: "2027-02-09", city: "lisbon", overnight: "ch-motel", stops: [{ ref: "tr-flight" }, { ref: "ch-motel" }, { ref: "ch-market" }] },
  { date: "2027-02-10", city: "porto", overnight: "tw-house", stops: [{ ref: "tr-drive" }, { ref: "gr-lunch" }, { ref: "tk-church" }, { ref: "tw-house" }, { ref: "tw-pub" }] },
  { date: "2027-02-11", city: "mount-test", overnight: "tw-house", stops: [{ ref: "mc-walk" }, { ref: "tw-pub" }] },
  { date: "2027-02-12", city: "lisbon", overnight: "ch-motel", stops: [{ ref: "tk-church" }, { refs: ["dest-millbrook"] }, { ref: "ch-motel" }] },
  { date: "2027-02-13", city: "stonebridge", overnight: "ak-hotel", stops: [{ ref: "tr-flight-2" }, { ref: "hb-tour" }, { ref: "ak-hotel" }] },
  { date: "2027-02-14", city: "faraway", stops: [{ ref: "ak-museum" }, { ref: "tr-home" }] },
];

describe("tripRoute", () => {
  const route = tripRoute(days, cityOf);
  const visit = (city: string) => route.visits.find((v) => v.city === city)!;

  it("counts the nights a city is slept in, not the span from first arrival to last departure", () => {
    expect(visit("lisbon")).toMatchObject({ nights: 2, arrive: "2027-02-09", depart: "2027-02-13" });
    expect(visit("lisbon").stays).toEqual([
      { city: "lisbon", checkIn: "2027-02-09", checkOut: "2027-02-10", nights: 1 },
      { city: "lisbon", checkIn: "2027-02-12", checkOut: "2027-02-13", nights: 1 },
    ]);
    expect(visit("porto")).toMatchObject({ nights: 2, arrive: "2027-02-10", depart: "2027-02-12", stays: [{ checkIn: "2027-02-10", checkOut: "2027-02-12", nights: 2 }] });
    expect(visit("faraway")).toMatchObject({ nights: 1, arrive: "2027-02-13", depart: "2027-02-14" });
  });

  it("gives a place passed through on two days no nights, and a one-day visit no depart", () => {
    expect(visit("sintra")).toMatchObject({ nights: 0, stays: [], arrive: "2027-02-10", depart: "2027-02-12", dates: ["2027-02-10", "2027-02-12"] });
    expect(visit("millbrook")).toMatchObject({ nights: 0, arrive: "2027-02-10", depart: "2027-02-12" });
    expect(visit("mount-test")).toMatchObject({ nights: 0, arrive: "2027-02-11" });
    expect(visit("mount-test").depart).toBeUndefined();
  });

  it("orders the cities as the stops first reach them, transport legs aside", () => {
    expect(route.visits.map((v) => `${v.order}.${v.city}`)).toEqual(["1.lisbon", "2.millbrook", "3.sintra", "4.porto", "5.mount-test", "6.stonebridge", "7.faraway"]);
  });

  it("draws an out-and-back once and the flight north from where it leaves", () => {
    expect(route.path).toEqual(["lisbon", "millbrook", "sintra", "porto", "mount-test", "porto", "sintra", "millbrook", "lisbon", "stonebridge", "faraway"]);
    expect(route.legs).toEqual([
      ["lisbon", "millbrook"],
      ["millbrook", "sintra"],
      ["sintra", "porto"],
      ["porto", "mount-test"],
      ["lisbon", "stonebridge"],
      ["stonebridge", "faraway"],
    ]);
  });

  it("keeps to the trip's cities when told which they are, and skips a night in the air", () => {
    const r = tripRoute([...days.slice(0, 1), { date: "2027-02-10", city: "transit", overnight: "in-flight", stops: [{ ref: "ak-museum" }] }], cityOf, (s) => s !== "faraway");
    expect(r.visits.map((v) => v.city)).toEqual(["lisbon"]);
    expect(r.stays).toHaveLength(1);
  });
});

describe("destinationDrift", () => {
  const route = tripRoute(days, cityOf);
  const chc = route.visits.find((v) => v.city === "lisbon");
  const sintra = route.visits.find((v) => v.city === "sintra");

  it("accepts a row that says what the day files say (empty nights for a place with none)", () => {
    expect(destinationDrift({ id: "dest-lisbon", order: "1", arrive: "2027-02-09", depart: "2027-02-13", nights: "2" }, chc)).toEqual([]);
    expect(destinationDrift({ id: "dest-sintra", order: 3, arrive: "2027-02-10", depart: "2027-02-12", nights: "" }, sintra)).toEqual([]);
  });

  it("names each field that drifted and the value to set", () => {
    const out = destinationDrift({ id: "dest-lisbon", order: "2", arrive: "2027-02-09", depart: "2027-02-13", nights: "4" }, chc);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("set order=1");
    expect(out[1]).toMatch(/nights is 4, the day files sleep there 2 nights \(2027-02-09 → 2027-02-10, 2027-02-12 → 2027-02-13\): set nights=2/);
    expect(destinationDrift({ id: "dest-sintra", order: "3", arrive: "2027-02-10", depart: "", nights: "2" }, sintra)).toEqual([
      expect.stringContaining("set depart=2027-02-12"),
      expect.stringContaining("set nights="),
    ]);
  });
});

describe("the whole-trip map: sleep stops, places passed through, the journey", () => {
  const route = tripRoute(days, cityOf);

  it("steps follow the journey in travel order with the day each city is reached, the way back included", () => {
    expect(route.steps.map((s) => s.city)).toEqual(["lisbon", "millbrook", "sintra", "porto", "mount-test", "porto", "sintra", "millbrook", "lisbon", "stonebridge", "faraway"]);
    expect(route.steps.find((s) => s.city === "mount-test")?.date).toBe("2027-02-11");
    expect(route.steps.at(-2)).toEqual({ city: "stonebridge", date: "2027-02-13" });
  });

  it("numbers only the cities we sleep in, by their first night, a city slept in twice once", () => {
    expect(sleepStops(route)).toEqual([
      { city: "lisbon", number: 1, nights: 2, stays: [expect.objectContaining({ checkIn: "2027-02-09" }), expect.objectContaining({ checkIn: "2027-02-12" })] },
      { city: "porto", number: 2, nights: 2, stays: [expect.objectContaining({ checkIn: "2027-02-10", checkOut: "2027-02-12" })] },
      { city: "faraway", number: 3, nights: 1, stays: [expect.objectContaining({ checkIn: "2027-02-13" })] },
    ]);
  });

  it("lists every place passed through once, in the order first reached", () => {
    const passes = passedThrough(route);
    expect(passes.map((v) => v.city)).toEqual(["millbrook", "sintra", "mount-test", "stonebridge"]);
    // Lake Sintra is reached on two days but is one place.
    expect(passes.find((v) => v.city === "sintra")?.dates).toEqual(["2027-02-10", "2027-02-12"]);
  });

  it("turns the steps into one continuous journey: drives, and the flight north landing in Midhaven", () => {
    const legs = journeyLegs(route, [
      { date: "2027-02-09", from: "faraway", to: "lisbon" },
      { date: "2027-02-13", from: "lisbon", to: "midhaven" },
    ]);
    // Continuous: each leg starts where the one before ended.
    expect(legs.length).toBeGreaterThan(1);
    for (let i = 1; i < legs.length; i++) expect(legs[i].from).toBe(legs[i - 1].to);
    expect(legs[0]).toEqual({ from: "lisbon", to: "millbrook", date: "2027-02-10", mode: "drive" });
    expect(legs.filter((l) => l.mode === "flight")).toEqual([{ from: "lisbon", to: "midhaven", date: "2027-02-13", mode: "flight" }]);
    expect(legs.slice(-2)).toEqual([
      { from: "midhaven", to: "stonebridge", date: "2027-02-13", mode: "drive" },
      { from: "stonebridge", to: "faraway", date: "2027-02-13", mode: "drive" },
    ]);
    // The out-and-back to the mountains is all there: out and back again.
    expect(legs.filter((l) => l.from === "porto" && l.to === "sintra")).toHaveLength(1);
    expect(legs.filter((l) => l.from === "sintra" && l.to === "porto")).toHaveLength(1);
  });

  it("without flights every leg is a drive", () => {
    expect(journeyLegs(route).every((l) => l.mode === "drive")).toBe(true);
    expect(journeyLegs(route)).toHaveLength(route.steps.length - 1);
  });
});
