import { describe, expect, it } from "vitest";
import type { ContentBundle } from "@/shared/schema";
import { weatherKind } from "@/shared/weather";
import { forecastFor, weatherCities } from "./weather";

const hotel = (id: string, city: string, check_in: string, check_out: string) => ({ id, city, status: "booked", check_in, check_out });
const day = (date: string, city: string, overnight?: string) => ({ date, city, overnight, stops: [] });
const data = {
  hotels: [
    hotel("bj", "Lisbon", "2026-11-08", "2026-11-12"),
    hotel("xa", "Lagos", "2026-11-12", "2026-11-14"),
    hotel("sh", "Faraway", "2026-11-16", "2026-11-20"),
    hotel("cq", "Millbrook", "2026-11-14", "2026-11-16"),
  ],
  days: [
    day("2026-11-08", "transit", "bj"),
    day("2026-11-09", "lisbon", "bj"),
    day("2026-11-12", "lisbon", "xa"),
    day("2026-11-15", "millbrook", "cq"),
    day("2026-11-16", "faraway", "sh"),
    day("2026-11-17", "faraway", "sh"),
    day("2026-11-18", "seacliff", "sh"),
    day("2026-11-20", "faraway", "in-flight"),
    day("2026-11-21", "transit"),
  ],
  destinations: [{ id: "dest-seacliff", day_trip_from: "faraway" }],
} as unknown as ContentBundle;

describe("weatherCities", () => {
  it("is where we are that day, in order", () => {
    expect(weatherCities(data, "2026-11-09")).toEqual(["lisbon"]);
    expect(weatherCities(data, "2026-11-08")).toEqual(["lisbon"]); // landing that night
    expect(weatherCities(data, "2026-11-12")).toEqual(["lisbon", "lagos"]);
    expect(weatherCities(data, "2026-11-16")).toEqual(["millbrook", "faraway"]);
    expect(weatherCities(data, "2026-11-20")).toEqual(["faraway"]);
    expect(weatherCities(data, "2026-11-21")).toEqual([]);
  });
  it("shows a day trip's own city, not its base", () => {
    expect(weatherCities(data, "2026-11-18")).toEqual(["seacliff"]);
  });
});

describe("weatherKind", () => {
  it("groups WMO codes", () => {
    expect([0, 1, 2, 3, 45, 53, 63, 81, 73, 86, 95, 99, null].map(weatherKind)).toEqual([
      "clear", "clear", "partly", "cloudy", "fog", "drizzle", "rain", "rain", "snow", "snow", "storm", "storm", "cloudy",
    ]);
  });
});

it("forecastFor finds one city's day", () => {
  const w = { city: "lagos", date: "2026-11-13", code: 0, t_max: 12, t_min: 2, feels_max: null, feels_min: null, rain_chance: 0, rain_mm: 0, wind_max: 10 };
  expect(forecastFor({ fetched_at: null, days: [w] }, "lagos", "2026-11-13")).toBe(w);
  expect(forecastFor(undefined, "lagos", "2026-11-13")).toBeUndefined();
});
