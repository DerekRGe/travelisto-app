/**
 * Every fixture trip is at real places (roadmap O.16f): each destination, place to stay, leg end and weather town has
 * coordinates inside the box of the place it names (fixtures/trips/place-boxes.json), every itinerary stop that is a place resolves to one of those, and a place of the trip's own country is
 * inside the trip's map bounds too. A row at a made-up spot, or one that fell in the sea, fails here with its file and id.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type ItemCollection, ITEM_COLLECTIONS, type Row } from "../src/shared/plan/source";
import { parseTripSettings } from "../src/shared/trip-settings";
import { FIXTURE_TRIPS, FIXTURE_TRIPS_DIR } from "./fixture-trips";
import { readPlanFolder } from "./plan-folder";

type Box = { south: number; north: number; west: number; east: number };
const BOXES: Record<string, Box> = JSON.parse(readFileSync(path.join(FIXTURE_TRIPS_DIR, "place-boxes.json"), "utf8")).boxes;

/** "Lisbon", "São Paulo" -> "lisbon", "sao-paulo": the slug a row's city is written as. */
const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");

const inside = (b: Box, lat: number, lng: number) => lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;

interface Point {
  what: string;
  place: string;
  lat: string | undefined;
  lng: string | undefined;
}

/** The points a row names: an item's own, or a leg's two ends. */
function pointsOf(collection: ItemCollection, row: Row): Point[] {
  const what = `${collection} ${row.id}`;
  if (collection === "transport")
    return [
      { what: `${what} (from)`, place: row.from_city ?? "", lat: row.from_lat, lng: row.from_lng },
      { what: `${what} (to)`, place: row.to_city ?? "", lat: row.to_lat, lng: row.to_lng },
    ];
  const place = collection === "destinations" ? (row.name_en ?? "") : (row.city ?? "");
  return [{ what, place, lat: row.lat, lng: row.lng }];
}

/**
 * Stops that name no place on purpose, listed by trip, day and title with the reason. Every other stop (a sight, a meal, an activity, a hotel, shopping,
 * a show) must point at a placed item, so it is on the map and checked against its box above. A stop of kind `free` (time left open) or `transport` (a leg,
 * whose two ends are checked as the transport row's) is not a place and needs no entry.
 */
const NO_PLACE: { trip: string; date: string; title: string; reason: string }[] = [];

interface Stop {
  title?: string;
  ref?: string;
  refs?: string[];
  kind?: string;
}

/** The problems with a trip's itinerary stops: a physical stop that resolves to no item, an item with no coordinates, or one outside the box of its city. */
function stopProblems(trip: string, source: ReturnType<typeof readPlanFolder>): string[] {
  const byId = new Map<string, { collection: ItemCollection; row: Row }>();
  for (const c of ITEM_COLLECTIONS) for (const row of source.items[c].rows) if (row.id) byId.set(row.id, { collection: c, row });
  const problems: string[] = [];
  for (const day of source.days) {
    const date = String(day.data.date ?? day.name);
    for (const [i, stop] of ((day.data.stops as Stop[] | undefined) ?? []).entries()) {
      const where = `${trip} ${date} stop ${i + 1} "${stop.title ?? ""}"`;
      if (stop.kind === "free" || stop.kind === "transport") continue;
      if (NO_PLACE.some((e) => e.trip === trip && e.date === date && e.title === stop.title)) continue;
      const ids = [...(stop.refs ?? []), ...(stop.ref ? [stop.ref] : [])];
      if (!ids.length) problems.push(`${where}: names no item (give it a ref to a geocoded item, or list it in NO_PLACE with a reason)`);
      for (const id of ids) {
        const found = byId.get(id);
        if (!found) problems.push(`${where}: ref "${id}" is no item in this trip`);
        else
          for (const p of pointsOf(found.collection, found.row)) {
            const box = BOXES[slug(p.place)];
            if (!p.lat?.trim() || !p.lng?.trim()) problems.push(`${where}: ${p.what} has no coordinates`);
            else if (box && !inside(box, Number(p.lat), Number(p.lng))) problems.push(`${where}: ${p.what} is outside ${slug(p.place)}`);
          }
      }
    }
  }
  return problems;
}

describe("fixture trips are at real places", () => {
  it("finds the fixture trips", () => {
    expect(FIXTURE_TRIPS.length).toBeGreaterThan(0);
  });

  for (const { name, root } of FIXTURE_TRIPS) {
    it(`${name}: every itinerary stop that is a place resolves to an item with coordinates inside its box`, () => {
      expect(stopProblems(name, readPlanFolder(root))).toEqual([]);
    });
    it(`${name}: every destination, place to stay, leg end and weather town is inside the box of the place it names`, () => {
      const settings = parseTripSettings(JSON.parse(readFileSync(path.join(root, "trip.json"), "utf8")));
      const source = readPlanFolder(root);
      const points: Point[] = [
        ...settings.weatherCities.map((w) => ({ what: `weatherCities ${w.city}`, place: w.city, lat: String(w.lat), lng: String(w.lng) })),
        ...ITEM_COLLECTIONS.flatMap((c) => source.items[c].rows.flatMap((r) => pointsOf(c, r))),
      ];
      // The trip's own towns: its weather towns and its destinations. Their points are inside the trip's map bounds as well.
      const own = new Set([...settings.weatherCities.map((w) => slug(w.city)), ...source.items.destinations.rows.map((r) => slug(r.name_en ?? ""))]);
      const problems: string[] = [];
      for (const p of points) {
        const lat = Number(p.lat);
        const lng = Number(p.lng);
        const box = BOXES[slug(p.place)];
        if (!p.lat?.trim() || !p.lng?.trim() || !Number.isFinite(lat) || !Number.isFinite(lng)) problems.push(`${p.what}: no coordinates`);
        else if (!box) problems.push(`${p.what}: "${p.place}" has no box in fixtures/trips/place-boxes.json; add one`);
        else if (!inside(box, lat, lng)) problems.push(`${p.what}: ${lat}, ${lng} is outside ${slug(p.place)}`);
        else if (own.has(slug(p.place)) && !inside(settings.map.countryBounds, lat, lng)) problems.push(`${p.what}: ${lat}, ${lng} is outside the trip's map.countryBounds`);
      }
      expect(problems).toEqual([]);
    });
  }

  it("each box is a real box: south below north, west of east, on the globe", () => {
    for (const [place, b] of Object.entries(BOXES)) {
      expect(b.south, place).toBeLessThan(b.north);
      expect(b.west, place).toBeLessThan(b.east);
      expect(Math.abs(b.south) <= 90 && Math.abs(b.north) <= 90 && Math.abs(b.west) <= 180 && Math.abs(b.east) <= 180, place).toBe(true);
    }
  });
});
