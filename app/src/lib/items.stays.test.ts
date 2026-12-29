import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { buildCities, routeCities, stayDates, tripRouteOf } from "./items";

/** Lisbon slept in on the first and last night with Porto between, Sintra passed through twice. */
const content = {
  destinations: [
    { id: "dest-lisbon", status: "chosen", name_en: "Lisbon", lat: -43.5, lng: 172.6, order: 1, arrive: "2027-02-09", depart: "2027-02-13", nights: 4 },
    { id: "dest-porto", status: "chosen", name_en: "Porto", lat: -44.2, lng: 170.1, order: 2, arrive: "2027-02-10", depart: "2027-02-12", nights: 2 },
    { id: "dest-sintra", status: "chosen", name_en: "Lake Sintra", lat: -44.0, lng: 170.5, order: 3, arrive: "2027-02-10", depart: "2027-02-12" },
  ],
  hotels: [
    { id: "ch-motel", city: "Lisbon" },
    { id: "tw-house", city: "Porto" },
  ],
  restaurants: [{ id: "tk-bakery", city: "sintra" }],
  experiences: [],
  shopping: [],
  places: [],
  days: [
    { date: "2027-02-09", city: "lisbon", overnight: "ch-motel", stops: [{ title: "Motel", ref: "ch-motel" }] },
    { date: "2027-02-10", city: "porto", overnight: "tw-house", stops: [{ title: "Bakery", ref: "tk-bakery" }, { title: "House", ref: "tw-house" }] },
    { date: "2027-02-11", city: "porto", overnight: "tw-house", stops: [] },
    { date: "2027-02-12", city: "lisbon", overnight: "ch-motel", stops: [{ title: "Bakery", ref: "tk-bakery" }, { title: "Motel", ref: "ch-motel" }] },
  ],
} as unknown as ContentBundle;

describe("cities from the day files", () => {
  const cities = buildCities(content);
  const city = (slug: string) => cities.find((c) => c.slug === slug)!;

  it("takes nights and stays from where we sleep, never the row's span", () => {
    expect(city("lisbon")).toMatchObject({ nights: 2, arrive: "2027-02-09", depart: "2027-02-13" });
    expect(city("lisbon").stays?.map((s) => s.nights)).toEqual([1, 1]);
    expect(city("sintra")).toMatchObject({ nights: 0, visits: ["2027-02-10", "2027-02-12"] });
  });

  it("puts the route in the order the days reach it, with each leg once", () => {
    expect(routeCities(cities).map((c) => c.slug)).toEqual(["lisbon", "sintra", "porto"]);
    expect(tripRouteOf(content).legs).toEqual([
      ["lisbon", "sintra"],
      ["sintra", "porto"],
    ]);
  });

  it("writes the dates short: each stay, or each day of a visit without a night", () => {
    expect(stayDates(city("lisbon"))).toBe("9–10, 12–13 Feb");
    expect(stayDates(city("porto"))).toBe("10–12 Feb");
    expect(stayDates(city("sintra"))).toBe("10, 12 Feb");
  });
});
