/**
 * Builds the airport table the whole-trip map falls back on (src/lib/airports.ts): IATA code -> where it is, the city it
 * serves and its time zone, for every airport with scheduled flights. A flight whose `segments` name airports the plan
 * has no row for (the travelers' home airport, a connection) is drawn and timed from it.
 *
 *   npx tsx scripts/airports.ts <airports.csv> [<airports.json>] [--date 2026-12-10]
 *
 * Never downloads anything: fetch the inputs by hand into a scratch folder outside the repo, then commit the output
 * (src/lib/airports.data.json).
 *
 * - <airports.csv>: OurAirports, https://davidmegginson.github.io/ourairports-data/airports.csv (public domain,
 *   https://ourairports.com/data/). Coordinates, city and code. Kept: large airports, and medium and small ones with
 *   scheduled service, that have a three-letter IATA code.
 * - <airports.json> (optional): mwgg/Airports, https://raw.githubusercontent.com/mwgg/Airports/master/airports.json
 *   (MIT licence, Copyright (c) 2014 mwgg). Only its `tz` (IANA time zone) is used, matched by ICAO code, else IATA.
 * - --date: the day the inputs were downloaded (default today), written into the output.
 *
 * The output is compact: `zones` is the list of time zones, and each airport is [lat, lng, city, zone index or -1].
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export type AirportRow = [lat: number, lng: number, city: string, zone: number];
export interface AirportFile {
  source: string;
  date: string;
  zones: string[];
  airports: Record<string, AirportRow>;
}

export const SOURCE =
  "OurAirports airports.csv (public domain, ourairports.com/data); time zones from mwgg/Airports airports.json (MIT licence, Copyright (c) 2014 mwgg)";

/** RFC 4180 CSV: quoted fields may hold commas, newlines and doubled quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

/** The kinds kept, larger first. A Map, so a type such as "constructor" is never mistaken for one. */
const RANK = new Map([
  ["large_airport", 3],
  ["medium_airport", 2],
  ["small_airport", 1],
]);

/**
 * Zones the sources get wrong, by IATA code, checked by hand: each wins over the joined zone. mwgg puts Nouadhibou
 * (Mauritania, UTC+0) in Western Sahara's Africa/El_Aaiun (UTC+1), which would time its flights an hour off.
 */
export const ZONE_FIXES: Readonly<Record<string, string>> = { NDB: "Africa/Nouakchott" };

/** A coordinate written as a number within `limit` degrees either way (a blank field is not 0). */
const coord = (text: string | undefined, limit: number) => {
  const n = text?.trim() ? Number(text) : Number.NaN;
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : undefined;
};
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Whether an IANA zone name is one this runtime knows. */
const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Hours `tz` is ahead of UTC in mid-January (no daylight saving in the north; a little in the south, well inside the margin). */
function offsetHours(tz: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).format(Date.UTC(2027, 0, 15));
  const m = name.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) + Number(m[3] ?? 0) / 60) : 0;
}

/**
 * A zone within five hours of the sun's time at that longitude (either way round the date line). Catches a zone joined to
 * the wrong airport (a reused code), which would time its flights hours off; no real zone is that far from its sun.
 */
export const plausibleZone = (tz: string, lng: number) => [lng - 360, lng, lng + 360].some((l) => Math.abs(l / 15 - offsetHours(tz)) <= 5);

/** The table from OurAirports' CSV text and (optionally) mwgg's JSON zones. */
export function buildAirports(csv: string, zonesJson: Record<string, { iata?: string; icao?: string; tz?: string }> = {}, date = new Date().toISOString().slice(0, 10)): AirportFile {
  const [head, ...rows] = parseCsv(csv);
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`airports.csv has no "${name}" column: is it OurAirports' airports.csv?`);
    return i;
  };
  const [TYPE, NAME, LAT, LNG, CITY, SCHEDULED, ICAO, IATA, GPS, IDENT] = ["type", "name", "latitude_deg", "longitude_deg", "municipality", "scheduled_service", "icao_code", "iata_code", "gps_code", "ident"].map(col);
  const tzByIata = new Map<string, string>();
  const tzByIcao = new Map<string, string>();
  for (const a of Object.values(zonesJson)) {
    if (!a.tz || !validZone(a.tz)) continue;
    if (a.iata && /^[A-Z]{3}$/.test(a.iata) && !tzByIata.has(a.iata)) tzByIata.set(a.iata, a.tz);
    if (a.icao) tzByIcao.set(a.icao, a.tz);
  }
  const best = new Map<string, { rank: number; row: string[] }>();
  for (const r of rows) {
    const code = r[IATA]?.trim();
    const rank = RANK.get(r[TYPE]) ?? 0;
    if (!code || !/^[A-Z]{3}$/.test(code) || !rank) continue;
    if (rank < 3 && r[SCHEDULED] !== "yes") continue;
    if (coord(r[LAT], 90) === undefined || coord(r[LNG], 180) === undefined) continue;
    const prev = best.get(code);
    if (!prev || rank > prev.rank) best.set(code, { rank, row: r });
  }
  const zones: string[] = [];
  const zoneIx = new Map<string, number>();
  const airports: Record<string, AirportRow> = {};
  for (const code of [...best.keys()].sort()) {
    const r = best.get(code)!.row;
    // A hand-checked fix first. Then ICAO: IATA codes are sometimes reused, and the two sources can disagree on which
    // airport holds one.
    const tz = (Object.hasOwn(ZONE_FIXES, code) ? ZONE_FIXES[code] : undefined) ?? [r[ICAO], r[GPS], r[IDENT]].map((x) => x && tzByIcao.get(x)).find(Boolean) ?? tzByIata.get(code);
    let z = -1;
    if (tz && plausibleZone(tz, Number(r[LNG]))) {
      if (!zoneIx.has(tz)) {
        zoneIx.set(tz, zones.length);
        zones.push(tz);
      }
      z = zoneIx.get(tz)!;
    }
    airports[code] = [round(Number(r[LAT])), round(Number(r[LNG])), r[CITY]?.trim() || r[NAME].trim(), z];
  }
  return { source: SOURCE, date, zones, airports };
}

export const OUT = fileURLToPath(new URL("../src/lib/airports.data.json", import.meta.url));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const dateAt = args.indexOf("--date");
  const date = dateAt >= 0 ? args.splice(dateAt, 2)[1] : undefined;
  const [csvPath, jsonPath] = args;
  if (!csvPath) {
    process.stderr.write("usage: npx tsx scripts/airports.ts <OurAirports airports.csv> [<mwgg airports.json>] [--date YYYY-MM-DD]\n");
    process.exit(2);
  }
  const table = buildAirports(readFileSync(csvPath, "utf8"), jsonPath ? JSON.parse(readFileSync(jsonPath, "utf8")) : {}, date);
  writeFileSync(OUT, `${JSON.stringify(table)}\n`);
  const n = Object.keys(table.airports).length;
  const zoned = Object.values(table.airports).filter((a) => a[3] >= 0).length;
  process.stdout.write(`wrote ${OUT}: ${n} airports, ${zoned} with a time zone, ${table.zones.length} zones\n`);
}
