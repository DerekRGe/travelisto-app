/**
 * The fixture trip's day files on the day map: a drive is a line between numbered stops, never a pin or a number,
 * and "fill up before the hills" is neither. Reads the plan as the build does (day files, data CSVs), so a day file
 * that puts a drive back as a stop fails here as well as in `npm run validate`.
 */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { buildIndex } from "@/lib/items";
import { planDay } from "@/shared/stop-edits";
import { type ContentBundle, DayFrontMatter, Destination, Experience, Hotel, Place, Restaurant, Shop, TransportLeg } from "@/shared/schema";
import { contentRoot } from "../../../scripts/content-root";
import { dayMap, looseEnds, mapStops } from "./dayPins";

const REPO = contentRoot();
const csv = <T,>(file: string, schema: z.ZodType<T>): T[] => {
  const abs = path.join(REPO, file);
  if (!fs.existsSync(abs)) return [];
  const rows = Papa.parse<Record<string, string>>(fs.readFileSync(abs, "utf8"), { header: true, skipEmptyLines: "greedy", transform: (v) => v.replace(/<!--\s*history\s*-->/g, "").trim() }).data;
  return rows.flatMap((r) => {
    const p = schema.safeParse(r);
    return p.success ? [p.data] : [];
  });
};
const bundle = {
  destinations: csv("data/destinations.csv", Destination),
  hotels: csv("research/hotels/options.csv", Hotel),
  restaurants: csv("data/restaurants.csv", Restaurant),
  shopping: csv("data/shopping.csv", Shop),
  experiences: csv("data/experiences.csv", Experience),
  transport: csv("data/transport.csv", TransportLeg),
  places: csv("data/places.csv", Place),
} as unknown as ContentBundle;
const index = buildIndex(bundle);
const day = (date: string) => DayFrontMatter.parse(matter(fs.readFileSync(path.join(REPO, `itinerary/days/${date}.md`), "utf8")).data);
const mapOf = (date: string) => {
  const d = day(date);
  return { stops: d.stops, ...dayMap(mapStops(planDay(date, () => d.stops, {}).stops), index, [], { date }) };
};
/** The day as the pages draw it: with the night's hotel pin (ItineraryPage, DayPage). */
const pageMapOf = (date: string) => {
  const d = day(date);
  const h = d.overnight ? index.get(d.overnight) : undefined;
  const extra = h?.lat != null && h.lng != null ? [{ id: "hotel", itemId: h.id, lat: h.lat, lng: h.lng, label: h.name_en, kind: "hotel" as const, icon: "hotel" as const, showLabel: true }] : [];
  return dayMap(mapStops(planDay(date, () => d.stops, {}).stops), index, extra, { date });
};
const DATES = ["2027-02-09", "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13", "2027-02-14"];
const leg = (id: string) => bundle.transport.find((l) => l.id === id)!;
const close = (a: [number, number], lng?: number | null, lat?: number | null) => Math.abs(a[0] - (lng ?? NaN)) < 1e-4 && Math.abs(a[1] - (lat ?? NaN)) < 1e-4;

describe("the fixture trip's day maps", () => {
  it("no day keeps a drive, a ride or a fuel stop as a stop", () => {
    expect(DATES.flatMap((date) => day(date).stops)).not.toHaveLength(0);
    for (const date of DATES)
      for (const s of day(date).stops) {
        expect(s.title, date).not.toMatch(/^(drive|uber|taxi)\b|\bfuel\b/i);
        const row = s.ref ? bundle.transport.find((l) => l.id === s.ref) : undefined;
        const kind = row ? (row.kind === "flight" ? "flight" : bundle.transport.some((x) => x.part_of === row.id) ? "hire" : row.kind) : "flight";
        expect(["flight", "hire"], `${date} ${s.title}`).toContain(kind); // a stop with no transport row is not a ride
      }
  });

  it("Thu 11 Feb: the stops are numbered 1-2 in order, the drive is one line from the Lisbon apartment to the Sintra cottage", () => {
    const { stops, pins, lines } = mapOf("2027-02-11");
    expect(stops.map((s) => s.ref)).toEqual(["si-quinta-cottage", "si-pena-trail"]);
    expect(stops[0].travel).toMatch(/fill up before the motorway/);
    const numbered = pins.filter((p) => p.number);
    expect(numbered.map((p) => [p.number, p.itemId])).toEqual(stops.map((s, i) => [i + 1, s.ref]));
    // Nothing on the map for the drive itself or for the fuel advice; the apartment the drive leaves from is a start point, not a stop.
    const drive = leg("tr-lx-si");
    const apartment = pins.filter((p) => close([p.lng, p.lat], drive.from_lng, drive.from_lat));
    expect(apartment.map((p) => [p.id, p.number, p.label])).toEqual([["start-travel-0", undefined, "Start: Casa Rio Alfama"]]);
    expect(pins.some((p) => /fill up|fuel/i.test(`${p.label} ${p.itemId}`))).toBe(false);
    const line = lines.find((l) => l.id === "travel-0")!;
    expect(close(line.coordinates[0], drive.from_lng, drive.from_lat)).toBe(true);
    expect(line.coordinates).toHaveLength(2); // the apartment, then the cottage
    expect(close(line.coordinates.at(-1)!, drive.to_lng, drive.to_lat) || pins.some((p) => p.itemId === "si-quinta-cottage" && close(line.coordinates.at(-1)!, p.lng, p.lat))).toBe(true);
    expect(lines.filter((l) => l.id.startsWith("leg-"))).toEqual([]);
  });

  it("Wed 10 Feb: the optional Santa Luzia lookout is stop 3 and a numbered pin like the others", () => {
    const { stops, pins, lines, unplotted } = mapOf("2027-02-10");
    expect(stops.map((s) => s.ref ?? s.title)).toEqual(["lx-belem-walk", "lx-miradouro-cafe", "lx-santa-luzia"]);
    expect(unplotted).toEqual([]);
    expect(pins.filter((p) => p.number).map((p) => p.number)).toEqual([1, 2, 3]);
    const drive = leg("tr-lx-belem");
    const line = lines.find((l) => l.id === "travel-0")!;
    expect(close(line.coordinates[0], drive.from_lng, drive.from_lat)).toBe(true);
  });

  it("Tue 9 Feb: the flight and the hire desk are stops; the hire car's drive is a line, not a pin", () => {
    const { stops, pins, lines } = mapOf("2027-02-09");
    expect(stops.map((s) => s.ref)).toEqual(["tr-flight-out", "tr-car-hire", "lx-casa-rio", "lx-fish-grill"]);
    // Every stop has its number, in order; no pin is a drive.
    expect(pins.filter((p) => p.number).map((p) => p.number)).toEqual([1, 2, 3, 4]);
    expect(pins.filter((p) => p.itemId?.startsWith("tr-ht-"))).toEqual([]);
    expect(lines.find((l) => l.id === "leg-0")).toBeDefined(); // the flight
  });

  it("every line on every day runs between two points (no line starts or ends where nothing is)", () => {
    for (const date of DATES) {
      const { pins, lines } = pageMapOf(date);
      expect(looseEnds(pins, lines), date).toEqual([]);
      expect(lines.length, date).toBeGreaterThan(0);
    }
  });

  it("start points are unnumbered, named for the place, and tap through to it", () => {
    const starts = DATES.flatMap((date) => pageMapOf(date).pins.filter((p) => /^(start|end)-/.test(p.id)).map((p) => ({ date, ...p })));
    expect(starts).not.toHaveLength(0);
    for (const p of starts) {
      expect(p.number).toBeUndefined();
      expect(p.label).toMatch(/^(Start|End): \S/);
    }
    expect(starts.find((p) => p.date === "2027-02-11")).toMatchObject({ icon: "hotel", itemId: "lx-casa-rio" });
  });

  it("a stop dragged elsewhere loses its drive on the map (its words are stale too); one added before it doesn't", () => {
    const d = day("2027-02-11");
    const order = { date: "2027-02-11", stop_keys: ["2027-02-11~si-pena-trail", "2027-02-11~si-quinta-cottage"], set_by: "Traveler A", set_at: "2027-02-11T08:00:00+13:00" };
    const dragged = mapStops(planDay("2027-02-11", () => d.stops, { orders: new Map([["2027-02-11", order]]) }).stops);
    expect(dragged.some((s) => s.travel_ref)).toBe(false);
    const added = { id: "se-coffee1", date: "2027-02-11", action: "add" as const, title: "Coffee", kind: "meal" as const, time: "09:10", set_by: "Traveler B", set_at: "2027-02-10T20:00:00+13:00" };
    const withAdd = planDay("2027-02-11", () => d.stops, { edits: [added] }).stops;
    expect(withAdd[1].travelKept).toBe(false);
    expect(mapStops(withAdd)[1].travel_ref).toBe("tr-lx-si");
  });
});
