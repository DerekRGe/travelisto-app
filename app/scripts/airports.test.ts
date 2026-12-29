import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { airportLookup } from "../src/lib/airports";
import { type AirportFile, buildAirports, OUT, parseCsv, plausibleZone, ZONE_FIXES } from "./airports";

const HEAD = '"id","ident","type","name","latitude_deg","longitude_deg","elevation_ft","continent","iso_country","iso_region","municipality","scheduled_service","icao_code","iata_code","gps_code","local_code","home_link","wikipedia_link","keywords"';
const row = (ident: string, type: string, name: string, lat: number, lng: number, city: string, scheduled: string, iata: string) =>
  `1,"${ident}","${type}","${name}",${lat},${lng},0,"EU","PT","PT-11","${city}","${scheduled}","${ident}","${iata}","${ident}",,,,`;

describe("the airport table's generator (scripts/airports.ts)", () => {
  it("reads quoted CSV fields with commas, doubled quotes and line breaks", () => {
    expect(parseCsv('a,"b, c","say ""hi""",d\r\n"two\nlines",x\n')).toEqual([
      ["a", "b, c", 'say "hi"', "d"],
      ["two\nlines", "x"],
    ]);
  });

  it("keeps airports with scheduled flights and a code, the larger one for a shared code, with zones by ICAO then IATA", () => {
    const csv = [
      HEAD,
      row("LPPT", "large_airport", "Lisbon Airport", 38.7813, -9.13592, "Lisbon", "yes", "LIS"),
      row("LPXX", "small_airport", "Lisbon Strip", 38.9, -9.2, "Lisbon", "yes", "LIS"),
      row("LPNO", "medium_airport", "No Service Field", 39, -8, "Somewhere", "no", "NSF"),
      row("LPSM", "small_airport", "Small Island Field", 37.7, -25.6, "", "yes", "SMI"),
      row("LPHP", "heliport", "Pad", 38, -9, "Lisbon", "yes", "HPD"),
      row("LPNC", "medium_airport", "Codeless", 38, -9, "Lisbon", "yes", ""),
      row("LPWZ", "medium_airport", "Wrong Zone Field", 41, -8.6, "Porto, North", "yes", "WRZ"),
    ].join("\n");
    const zones = {
      LPPT: { icao: "LPPT", iata: "LIS", tz: "Europe/Lisbon" },
      X: { icao: "ZZZZ", iata: "SMI", tz: "Atlantic/Azores" },
      LPWZ: { icao: "LPWZ", iata: "WRZ", tz: "Asia/Tokyo" },
    };
    const t = buildAirports(csv, zones, "2026-12-03");
    expect(t.date).toBe("2026-12-03");
    expect(t.source).toMatch(/OurAirports.*public domain.*MIT/);
    expect(Object.keys(t.airports)).toEqual(["LIS", "SMI", "WRZ"]);
    const look = airportLookup(t);
    expect(look("LIS")).toEqual({ lat: 38.781, lng: -9.136, city: "Lisbon", zone: "Europe/Lisbon" });
    // No city: its name. A zone by IATA when no ICAO matches.
    expect(look("SMI")).toEqual({ lat: 37.7, lng: -25.6, city: "Small Island Field", zone: "Atlantic/Azores" });
    // A zone nowhere near its longitude is dropped, not trusted.
    expect(look("WRZ")).toEqual({ lat: 41, lng: -8.6, city: "Porto, North" });
    expect(look("NSF")).toBeUndefined();
    expect(look("toString")).toBeUndefined();
  });

  it("drops rows with a blank or out-of-range coordinate, and types that are not airport kinds", () => {
    const blank = (ident: string, lat: string, lng: string, iata: string) =>
      `1,"${ident}","medium_airport","Field ${iata}",${lat},${lng},0,"EU","PT","PT-11","Town","yes","${ident}","${iata}","${ident}",,,,`;
    const csv = [
      HEAD,
      blank("LPB1", "", "-9", "BLA"),
      blank("LPB2", "38", " ", "BLO"),
      blank("LPB3", "91", "-9", "NOR"),
      blank("LPB4", "38", "181", "EAS"),
      row("LPCT", "constructor", "Odd Type", 38, -9, "Lisbon", "yes", "CTR"),
      row("LPTS", "toString", "Odd Type", 38, -9, "Lisbon", "yes", "TST"),
      row("LPOK", "medium_airport", "Good Field", -90, 180, "Edge", "yes", "OKY"),
    ].join("\n");
    expect(Object.keys(buildAirports(csv, {}, "2026-12-03").airports)).toEqual(["OKY"]);
  });

  it("puts a hand-checked zone fix before the zone the sources join (Nouadhibou is in Mauritania's zone)", () => {
    expect(ZONE_FIXES.NDB).toBe("Africa/Nouakchott");
    const csv = [HEAD, row("GQPP", "large_airport", "Nouadhibou International Airport", 20.932, -17.03, "Nouadhibou", "yes", "NDB")].join("\n");
    const t = buildAirports(csv, { GQPP: { icao: "GQPP", iata: "NDB", tz: "Africa/El_Aaiun" } }, "2026-12-03");
    expect(airportLookup(t)("NDB")?.zone).toBe("Africa/Nouakchott");
  });

  it("checks a zone against the sun's time at the longitude, either way round the date line", () => {
    expect(plausibleZone("Europe/Lisbon", -9.1)).toBe(true);
    expect(plausibleZone("Asia/Tokyo", -8.6)).toBe(false);
    // UTC+14 at 157°W, UTC-10 at 157°W: both are the same sun.
    expect(plausibleZone("Pacific/Kiritimati", -157.4)).toBe(true);
    expect(plausibleZone("Pacific/Honolulu", -157.9)).toBe(true);
  });

  it("committed a table of a few thousand airports in the compact shape, with its source and date", () => {
    const t = JSON.parse(readFileSync(OUT, "utf8")) as AirportFile;
    expect(t.source).toMatch(/OurAirports/);
    expect(t.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const rows = Object.entries(t.airports);
    expect(rows.length).toBeGreaterThan(3000);
    expect(rows.length).toBeLessThan(6000);
    for (const z of t.zones) expect(() => new Intl.DateTimeFormat("en", { timeZone: z })).not.toThrow();
    for (const [code, [lat, lng, city, zone]] of rows) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      expect(Math.abs(lat)).toBeLessThanOrEqual(90);
      expect(Math.abs(lng)).toBeLessThanOrEqual(180);
      expect(city.length).toBeGreaterThan(0);
      expect(zone === -1 || (Number.isInteger(zone) && zone >= 0 && zone < t.zones.length)).toBe(true);
    }
    // Most have a zone: a connection's flight can be timed.
    expect(rows.filter(([, a]) => a[3] >= 0).length / rows.length).toBeGreaterThan(0.9);
    expect(airportLookup(t)("LIS")).toMatchObject({ city: "Lisbon", zone: "Europe/Lisbon" });
    // Every hand-checked fix is in the committed table: it was regenerated after the fix.
    for (const [code, zone] of Object.entries(ZONE_FIXES)) expect(airportLookup(t)(code)?.zone, code).toBe(zone);
  });
});
