import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { hasOwnStay, hotelStays, stayIndexOf, stayPart } from "./hotel-stays";
import { buildCities } from "./items";
import { buildQuoteContext } from "./quotes";

/** Lisbon on Tue 9 Feb and again on Fri 12 Feb, Porto in between: two stays, never "9–13 Feb". */
const content = {
  destinations: [
    { id: "dest-lisbon", status: "chosen", name_en: "Lisbon", lat: -43.5, lng: 172.6, order: 1, arrive: "2027-02-09", depart: "2027-02-13", nights: 2 },
    { id: "dest-porto", status: "chosen", name_en: "Porto", lat: -44.2, lng: 170.1, order: 2, arrive: "2027-02-10", depart: "2027-02-12", nights: 2 },
  ],
  hotels: [
    { id: "ch-tue", city: "Lisbon", status: "chosen", check_in: "2027-02-09", check_out: "2027-02-10" },
    { id: "ch-fri", city: "Lisbon", status: "chosen", check_in: "2027-02-12", check_out: "2027-02-13" },
    { id: "ch-undated", city: "Lisbon", status: "suggested" },
    { id: "tw-house", city: "Porto", status: "chosen", check_in: "2027-02-10", check_out: "2027-02-12" },
  ],
  restaurants: [],
  experiences: [],
  shopping: [],
  places: [],
  transport: [],
  days: [
    { date: "2027-02-09", city: "lisbon", overnight: "ch-tue" },
    { date: "2027-02-10", city: "porto", overnight: "tw-house" },
    { date: "2027-02-11", city: "porto", overnight: "tw-house" },
    { date: "2027-02-12", city: "lisbon", overnight: "ch-fri" },
  ],
} as unknown as ContentBundle;

const cities = buildCities(content);
const ch = hotelStays(cities.find((c) => c.slug === "lisbon"));
const tw = hotelStays(cities.find((c) => c.slug === "porto"));

describe("hotels per stay", () => {
  it("gives Lisbon two one-night stays, never the 16–20 span", () => {
    expect(ch).toEqual([
      { checkIn: "2027-02-09", checkOut: "2027-02-10", nights: 1 },
      { checkIn: "2027-02-12", checkOut: "2027-02-13", nights: 1 },
    ]);
    expect(tw).toEqual([{ checkIn: "2027-02-10", checkOut: "2027-02-12", nights: 2 }]);
  });

  it("names each stay: night 1 · Tue 9 Feb, night 2 · Fri 12 Feb; nothing extra for a city with one stay", () => {
    expect([stayPart(ch, 0), stayPart(ch, 1)]).toEqual(["night 1 · Tue 9 Feb", "night 2 · Fri 12 Feb"]);
    expect(stayPart(tw, 0)).toBeUndefined();
    expect(stayPart([{ checkIn: "2027-02-09", checkOut: "2027-02-10", nights: 1 }, { checkIn: "2027-02-12", checkOut: "2027-02-14", nights: 2 }], 1)).toBe("stay 2 · 12–14 Feb");
  });

  it("puts an option in the stay its own dates fall in; an undated one with the first stay", () => {
    expect(stayIndexOf(ch, { check_in: "2027-02-09", check_out: "2027-02-10" })).toBe(0);
    expect(stayIndexOf(ch, { check_in: "2027-02-12", check_out: "2027-02-13" })).toBe(1);
    expect(stayIndexOf(ch, {})).toBe(0);
    expect(hasOwnStay(ch, {})).toBe(false);
    // Dates that fit neither stay (an old plan) also go with the first, and say so.
    expect(stayIndexOf(ch, { check_in: "2027-02-18", check_out: "2027-02-19" })).toBe(0);
    expect(hasOwnStay(ch, { check_in: "2027-02-18", check_out: "2027-02-19" })).toBe(false);
    expect(stayIndexOf([], {})).toBe(-1);
  });

  it("prices each Lisbon hotel for its own one night, and an undated one for the first stay's night", () => {
    const q = buildQuoteContext(content);
    expect(q.nights("ch-tue")).toBe(1);
    expect(q.nights("ch-fri")).toBe(1);
    expect(q.nights("ch-undated")).toBe(1);
    expect(q.nights("tw-house")).toBe(2);
  });
});
