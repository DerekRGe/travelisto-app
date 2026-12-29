/**
 * Fill in / sanity-check coordinates in the data CSVs using OpenStreetMap Nominatim (WGS-84, no key).
 *
 *   npx tsx scripts/geocode.ts            # dry run: report blanks it can fill and rows > 1.5 km off
 *   npx tsx scripts/geocode.ts --write    # write filled blanks back (never overwrites existing values)
 *   npx tsx scripts/geocode.ts --write --fix-far   # also replace coordinates > 1.5 km from the match
 *
 * Nominatim policy: max 1 request/second, identify the app. Results are cached in .geocode-cache.json.
 */
import fs from "node:fs";
import path from "node:path";
import Papa from "papaparse";

const REPO = path.resolve(import.meta.dirname, "..", "..");
const CACHE = path.join(import.meta.dirname, "..", ".geocode-cache.json");
const WRITE = process.argv.includes("--write");
const FIX_FAR = process.argv.includes("--fix-far");
const FAR_KM = 1.5;

const FILES = [
  "research/hotels/options.csv",
  "data/restaurants.csv",
  "data/shopping.csv",
  "data/experiences.csv",
  "data/places.csv",
];

type Hit = { lat: number; lng: number; name: string } | null;
const cache: Record<string, Hit> = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, "utf8")) : {};
let last = 0;

async function search(q: string): Promise<Hit> {
  if (q in cache) return cache[q];
  const wait = 1100 - (Date.now() - last);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=cn&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { "User-Agent": "trip-engine-2027-planner/1.0 (private group trip app)" } });
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  const [top] = (await res.json()) as { lat: string; lon: string; display_name: string }[];
  const hit: Hit = top ? { lat: +(+top.lat).toFixed(6), lng: +(+top.lon).toFixed(6), name: top.display_name } : null;
  cache[q] = hit;
  fs.writeFileSync(CACHE, JSON.stringify(cache, null, 1));
  return hit;
}

function km(a: [number, number], b: [number, number]) {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function run() {
  for (const file of FILES) {
    const abs = path.join(REPO, file);
    if (!fs.existsSync(abs)) continue;
    const parsed = Papa.parse<Record<string, string>>(fs.readFileSync(abs, "utf8"), { header: true, skipEmptyLines: "greedy" });
    let changed = 0;
    for (const row of parsed.data) {
      if (row.status === "rejected") continue;
      // A trip with local-script names writes the city into name_local / address_local itself, so no city prefix is added.
      const city = "";
      // Try most specific first: local-script address, local-script name, English name.
      const queries = [
        row.address_local && `${row.address_local.split(/[·(（]/)[0].trim()}`,
        row.name_local && `${city}${row.name_local.replace(/[(（].*$/, "").trim()}`,
        row.name_en && `${row.name_en}, ${row.city}`,
      ].filter(Boolean) as string[];
      let hit: Hit = null;
      for (const q of queries) {
        hit = await search(q);
        if (hit) break;
      }
      const has = row.lat && row.lng;
      if (!hit) {
        if (!has) console.log(`  ? ${file} ${row.id}: no match`);
        continue;
      }
      if (!has) {
        console.log(`  + ${file} ${row.id}: ${hit.lat},${hit.lng}  (${hit.name.slice(0, 70)})`);
        if (WRITE) {
          row.lat = String(hit.lat);
          row.lng = String(hit.lng);
          changed++;
        }
      } else {
        const d = km([+row.lat, +row.lng], [hit.lat, hit.lng]);
        if (d > FAR_KM) {
          console.log(`  ! ${file} ${row.id}: ${d.toFixed(1)} km from OSM match (${hit.name.slice(0, 70)})`);
          if (WRITE && FIX_FAR) {
            row.lat = String(hit.lat);
            row.lng = String(hit.lng);
            changed++;
          }
        }
      }
    }
    if (WRITE && changed) {
      fs.writeFileSync(abs, Papa.unparse(parsed.data, { columns: parsed.meta.fields, newline: "\n" }) + "\n");
      console.log(`✓ ${file}: ${changed} rows updated`);
    }
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
