import { tripSettings } from "@/shared/trip-settings";

/**
 * Map helpers. Our data is WGS-84; Amap (高德, for trips in a country that blocks it) expects GCJ-02, so convert
 * before building Amap links. Google and Apple Maps take WGS-84 (Apple handles the offset itself abroad).
 */
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lat: number, lng: number) {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function tLat(x: number, y: number) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3;
  r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  return r;
}
function tLng(x: number, y: number) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3;
  r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3;
  return r;
}

/** WGS-84 -> GCJ-02 (Mars coordinates). Returns [lat, lng]. */
export function wgs2gcj(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng];
  let dLat = tLat(lng - 105, lat - 35);
  let dLng = tLng(lng - 105, lat - 35);
  const radLat = (lat / 180) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180) / ((A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lat + dLat, lng + dLng];
}

/** Open a pin in Amap (web / app). Name should include 中文 when we have it. */
export function amapUrl(lat: number, lng: number, name: string): string {
  const [gLat, gLng] = wgs2gcj(lat, lng);
  return `https://uri.amap.com/marker?position=${gLng.toFixed(6)},${gLat.toFixed(6)}&name=${encodeURIComponent(name)}&src=trip&coordinate=gaode&callnative=1`;
}

/** Directions to a pin in Google Maps (app or web). */
export function googleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

export function appleMapsUrl(lat: number, lng: number, name: string): string {
  return `https://maps.apple.com/?ll=${lat},${lng}&q=${encodeURIComponent(name)}`;
}

export type LngLat = [number, number];

/** A gentle curved arc between two points (quadratic Bézier), for route lines. */
export function arc(a: LngLat, b: LngLat, bend = 0.18, steps = 48): LngLat[] {
  const [x1, y1] = a;
  const [x2, y2] = b;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  // control point: perpendicular offset
  const cx = mx - dy * bend;
  const cy = my + dx * bend;
  const out: LngLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    out.push([u * u * x1 + 2 * u * t * cx + t * t * x2, u * u * y1 + 2 * u * t * cy + t * t * y2]);
  }
  return out;
}

/**
 * The great-circle path between two points (what a long flight actually flies), with longitudes kept
 * continuous so a trans-Pacific leg crosses the Pacific instead of wrapping back over Europe.
 */
export function greatCircle(a: LngLat, b: LngLat, steps = 64): LngLat[] {
  const rad = Math.PI / 180;
  const toV = ([lng, lat]: LngLat) => [Math.cos(lat * rad) * Math.cos(lng * rad), Math.cos(lat * rad) * Math.sin(lng * rad), Math.sin(lat * rad)];
  const va = toV(a);
  const vb = toV(b);
  const d = Math.acos(Math.min(1, Math.max(-1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2])));
  if (d < 1e-9) return [a, b];
  const out: LngLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const ka = Math.sin((1 - f) * d) / Math.sin(d);
    const kb = Math.sin(f * d) / Math.sin(d);
    const x = ka * va[0] + kb * vb[0];
    const y = ka * va[1] + kb * vb[1];
    const z = ka * va[2] + kb * vb[2];
    let lng = Math.atan2(y, x) / rad;
    lng += 360 * Math.round(((out.at(-1) ?? a)[0] - lng) / 360);
    out.push([lng, Math.atan2(z, Math.hypot(x, y)) / rad]);
  }
  return out;
}

/** The point `share` (0 to 1) of the way along a path, by its length on the map. */
export function pointAlong(path: readonly LngLat[], share: number): LngLat {
  if (path.length < 2) return path[0];
  const s = Math.min(1, Math.max(0, share));
  const lens = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
  const total = lens.reduce((a, b) => a + b, 0);
  if (!total) return path[0];
  let left = s * total;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i] || i === lens.length - 1) {
      const f = lens[i] ? Math.min(1, left / lens[i]) : 0;
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f];
    }
    left -= lens[i];
  }
  return path.at(-1)!;
}

/**
 * Shift longitudes so a set of points that straddles the date line sits on one side of it
 * (west longitudes + 360), keeping a Testport–Northgate day framed across the Pacific.
 * Returns the shift to add to a point's longitude (0 or 360 for west longitudes).
 */
export function pacificShift(lngs: number[]): (lng: number) => number {
  if (!lngs.length) return (lng) => lng;
  const span = Math.max(...lngs) - Math.min(...lngs);
  if (span <= 180) return (lng) => lng;
  // Would moving the west longitudes east make the set tighter?
  const shifted = lngs.map((l) => (l < 0 ? l + 360 : l));
  return Math.max(...shifted) - Math.min(...shifted) < span ? (lng) => (lng < 0 ? lng + 360 : lng) : (lng) => lng;
}

/** `lng` moved by whole turns to the copy of the world nearest `ref` (a point drawn beside a map centred there). */
export const nearLng = (lng: number, ref: number): number => lng + 360 * Math.round((ref - lng) / 360);

/**
 * The longitude a set of points is centred on: their mean once a set that straddles the date line is made continuous
 * (pacificShift), so 178 and -178 centre on 180, never on 0. Undefined for no points.
 */
export function centreLng(lngs: number[]): number | undefined {
  if (!lngs.length) return undefined;
  const shift = pacificShift(lngs);
  return lngs.reduce((s, l) => s + shift(l), 0) / lngs.length;
}

/** Straight-line distance in km between two WGS-84 points. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export interface TravelEstimate {
  mode: "walk" | "ride";
  minutes: number;
  km: number;
}

/**
 * Rough door-to-door time from map coordinates (no live routing):
 * walk up to ~1.8 km in a straight line (about 30 min) (streets add ~30%, 4.5 km/h); beyond that a taxi
 * or the metro (roads add ~40%, ~20 km/h in city traffic, +8 min to hail or reach a station).
 * Undefined when the points are the same place or in different cities.
 */
export function estimateTravel(a: { lat: number; lng: number }, b: { lat: number; lng: number }): TravelEstimate | undefined {
  const km = distanceKm(a, b);
  if (km < 0.15 || km > 40) return undefined;
  if (km <= 1.8) return { mode: "walk", km, minutes: Math.max(5, Math.round(((km * 1.3) / 4.5) * 60)) };
  return { mode: "ride", km, minutes: Math.round(((km * 1.4) / 20) * 60 / 5) * 5 + 8 };
}

/** Inside the trip's country (COUNTRY_BOUNDS): keeps home, and the far end of the flights, off maps and offline saves. */
export const inCountry = (lat?: number | null, lng?: number | null): boolean =>
  lat != null && lng != null && lat > tripSettings().map.countryBounds.south && lat < tripSettings().map.countryBounds.north && lng > tripSettings().map.countryBounds.west && lng < tripSettings().map.countryBounds.east;
