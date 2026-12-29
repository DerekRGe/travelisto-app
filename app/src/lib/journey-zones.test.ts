import { describe, expect, it } from "vitest";
import type { AirportLookup } from "@/lib/airports";
import { tripSettings } from "@/shared/trip-settings";
import { routeSlugs, stillLoading, zoneAtFor } from "./journey-zones";

// The fixture trip: its own zone, and one place off the route with a zone of its own (settings `cityZones`).
const table: AirportLookup = (code) => (code === "LAX" ? { lat: 33.94, lng: -118.41, city: "Los Angeles", zone: "America/Los_Angeles" } : code === "TST" ? { lat: 0, lng: 0, city: "Elsewhere", zone: "Asia/Tokyo" } : undefined);
const onRoute = (city: string) => city === "lisbon";

describe("zoneAtFor", () => {
  it("takes a city's zone from the settings first, then the trip's zone for a place on the route", () => {
    const at = zoneAtFor("flight", onRoute, table);
    expect(at({ code: "FAR", city: "faraway" })).toBe(tripSettings().cityZones?.faraway);
    // A code the table places elsewhere never moves a place of the trip.
    expect(at({ code: "TST", city: "lisbon" })).toBe(tripSettings().timeZone);
  });
  it("asks the airport table for a flight's airport the trip does not place: a connection, a home airport", () => {
    const at = zoneAtFor("flight", onRoute, table);
    expect(at({ code: "LAX" })).toBe("America/Los_Angeles");
    expect(at({ code: "LAX", city: "somewhere-else" })).toBe("America/Los_Angeles");
  });
  it("gives no zone rather than a guess", () => {
    expect(zoneAtFor("flight", onRoute, table)({ code: "XXX", city: "somewhere-else" })).toBeUndefined();
    // Before the table has loaded.
    expect(zoneAtFor("flight", onRoute)({ code: "LAX" })).toBeUndefined();
    // A train's station code is not an airport's.
    expect(zoneAtFor("train", onRoute, table)({ code: "LAX" })).toBeUndefined();
  });
});

describe("routeSlugs", () => {
  it("is the trip's route only: not a rejected place, nor a city the plan only has something in", () => {
    const city = (slug: string, over: object) => ({ slug, name_en: slug, lat: 1, lng: 1, ...over }) as Parameters<typeof routeSlugs>[0][number];
    const got = routeSlugs([city("lisbon", { status: "chosen", order: 1 }), city("stonebridge", { status: "rejected", order: 2 }), city("faraway", {})]);
    expect([...got]).toEqual(["lisbon"]);
  });
});

describe("stillLoading", () => {
  const untimed = { flights: [], timed: false };
  it("waits for the airport table, and stops waiting once it has loaded or failed", () => {
    expect(stillLoading(untimed, "flight", { wanted: true, loaded: false, failed: false })).toBe(true);
    expect(stillLoading(untimed, "flight", { wanted: true, loaded: true, failed: false })).toBe(false);
    expect(stillLoading(untimed, "flight", { wanted: true, loaded: false, failed: true })).toBe(false);
    expect(stillLoading(untimed, "train", { wanted: true, loaded: false, failed: false })).toBe(false);
    expect(stillLoading({ flights: [], timed: true }, "flight", { wanted: true, loaded: false, failed: false })).toBe(false);
  });
});
