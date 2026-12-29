/**
 * Coordinates out of a map link (Apple Maps, Google Maps, Amap/高德, a `geo:` link, or any link that carries a `lat,lng` pair).
 * Pure: no network. Short links (`maps.app.goo.gl/…`, `surl.amap.com/…`) carry no coordinates; `isShortMapLink` names them so the
 * Worker (worker/map-link.ts) can follow their redirects, and `redirectTarget` says which hosts it may follow to.
 *
 *   readMapLink("https://www.google.com/maps/place/X/@48.8584,2.2945,17z/data=!3d48.8583!4d2.2944")  // { lat: 48.8583, lng: 2.2944, from: "google" }
 *   readMapLink("https://uri.amap.com/marker?position=116.397,39.909")                              // GCJ-02 turned into WGS-84
 *
 * Stored coordinates are WGS-84 (src/shared/schema.ts `geo`). Amap speaks GCJ-02 unless a link says `coordinate=wgs84`, so Amap
 * coordinates are converted (the same maths as scripts/gcj2wgs.ts, and src/lib/geo.ts `wgs2gcj` for the way back).
 */

import { safeDecode } from "./safe-decode";

export type MapLinkSource = "google" | "apple" | "amap" | "geo" | "other";
/** POST /api/map-link: where a pasted link points, as WGS-84 coordinates. `ok: false` when it could not be found (the item is still saved). */
export interface MapLinkAnswer {
  ok: boolean;
  lat?: number;
  lng?: number;
  from?: MapLinkSource;
  /** True when a redirect was followed to find the coordinates. */
  resolved?: boolean;
}
export interface MapPoint {
  lat: number;
  lng: number;
  from: MapLinkSource;
}

// ---------- GCJ-02 -> WGS-84 ----------
const A = 6378245.0;
const EE = 0.00669342162296594323;
const outOfChina = (lng: number, lat: number) => lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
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
function delta(lng: number, lat: number): [number, number] {
  let dLat = tLat(lng - 105, lat - 35);
  let dLng = tLng(lng - 105, lat - 35);
  const radLat = (lat / 180) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sq = Math.sqrt(magic);
  dLat = (dLat * 180) / (((A * (1 - EE)) / (magic * sq)) * Math.PI);
  dLng = (dLng * 180) / ((A / sq) * Math.cos(radLat) * Math.PI);
  return [dLng, dLat];
}
/** GCJ-02 to WGS-84, accurate to about 1e-6 degrees. Outside the region Amap shifts, the two are the same. Returns [lat, lng]. */
export function gcjToWgs(lat: number, lng: number): [number, number] {
  if (outOfChina(lng, lat)) return [lat, lng];
  let wLng = lng;
  let wLat = lat;
  for (let i = 0; i < 5; i++) {
    const [dLng, dLat] = delta(wLng, wLat);
    wLng = lng - dLng;
    wLat = lat - dLat;
  }
  return [wLat, wLng];
}

// ---------- reading ----------
const NUM = "-?\\d{1,3}(?:\\.\\d+)?";
const PAIR = new RegExp(`^\\s*(${NUM})\\s*[,;\\s]\\s*(${NUM})\\s*$`);
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** A latitude and longitude that are real, and not the (0, 0) a missing value turns into. */
function valid(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** `lat,lng` as text, or null. */
function pair(v: string | null | undefined): [number, number] | null {
  const m = v?.match(PAIR);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return valid(lat, lng) ? [lat, lng] : null;
}

const hostIs = (host: string, ...names: string[]) => names.some((n) => host === n || host.endsWith(`.${n}`));
const isGoogleHost = (h: string) => /(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h) || hostIs(h, "goo.gl", "g.co", "googleusercontent.com");
const isAmapHost = (h: string) => hostIs(h, "amap.com", "autonavi.com", "gaode.com");
const isAppleHost = (h: string) => hostIs(h, "maps.apple.com", "maps.apple");

/** The first web address in a pasted text ("Dinner at Foo https://maps.apple.com/…" is what Apple's Share gives), https assumed when it has no scheme. */
export function linkIn(text: string): string | null {
  const raw = text.trim();
  if (!raw) return null;
  const withScheme = raw.match(/(?:https?|geo):[^\s<>"']+/i)?.[0];
  if (withScheme) return withScheme.replace(/[).,;]+$/, "");
  const bare = raw.match(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"']*)?/i)?.[0];
  return bare ? `https://${bare}` : null;
}

function parseUrl(link: string): URL | null {
  try {
    return new URL(link);
  } catch {
    return null;
  }
}

/** Every value a query or fragment holds, by lower-case name (the first of each). */
function params(u: URL): Map<string, string> {
  const out = new Map<string, string>();
  for (const src of [u.search, u.hash.includes("?") ? u.hash.slice(u.hash.indexOf("?")) : ""]) {
    for (const [k, v] of new URLSearchParams(src)) if (!out.has(k.toLowerCase())) out.set(k.toLowerCase(), v);
  }
  return out;
}

/** Amap's `lng,lat` (order!) as GCJ-02 unless the link says it is WGS-84. */
function amapPoint(value: string | undefined, wgs: boolean): MapPoint | null {
  const m = value?.match(PAIR);
  if (!m) return null;
  const lng = Number(m[1]);
  const lat = Number(m[2]);
  if (!valid(lat, lng)) return null;
  const [la, ln] = wgs ? [lat, lng] : gcjToWgs(lat, lng);
  return { lat: round(la), lng: round(ln), from: "amap" };
}

/**
 * The coordinates a link carries, or null when it carries none (a short link, a link to a name only).
 * Order of trust: a place's own pin before the map's centre, a named parameter before a pair found anywhere.
 */
export function readMapLink(text: string): MapPoint | null {
  const link = linkIn(text);
  if (!link) return null;

  const geo = link.match(/^geo:\s*(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i);
  if (geo) {
    const lat = Number(geo[1]);
    const lng = Number(geo[2]);
    return valid(lat, lng) ? { lat, lng, from: "geo" } : null;
  }

  const u = parseUrl(link);
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
  const host = u.hostname.toLowerCase();
  const q = params(u);
  // Query parameters have already had form decoding. Here a plus can separate coordinates in a path.
  const suffix = `${u.pathname}${u.search}${u.hash}`;
  const decoded = safeDecode(suffix) ?? suffix;

  // A link that wraps another (Google's consent page, a redirector): read what it points to.
  for (const key of ["continue", "url", "link", "q"]) {
    const inner = q.get(key);
    if (inner && /^https?:\/\//i.test(inner) && inner !== link) {
      const hit = readMapLink(inner);
      if (hit) return hit;
    }
  }

  if (isAmapHost(host)) {
    const wgs = (q.get("coordinate") ?? "").toLowerCase() === "wgs84";
    for (const key of ["position", "location", "lnglat", "center", "to", "from"]) {
      // `to` and `from` look like `lng,lat,name`.
      const v = q.get(key)?.split(",").slice(0, 2).join(",");
      const hit = amapPoint(v, wgs);
      if (hit) return hit;
    }
    const lat = Number(q.get("lat"));
    const lng = Number(q.get("lon") ?? q.get("lng"));
    if (q.has("lat") && valid(lat, lng)) {
      const [la, ln] = wgs ? [lat, lng] : gcjToWgs(lat, lng);
      return { lat: round(la), lng: round(ln), from: "amap" };
    }
    const at = decoded.match(new RegExp(`/(${NUM}),(${NUM})(?:[/?#]|$)`));
    if (at && valid(Number(at[2]), Number(at[1]))) {
      const [la, ln] = wgs ? [Number(at[2]), Number(at[1])] : gcjToWgs(Number(at[2]), Number(at[1]));
      return { lat: round(la), lng: round(ln), from: "amap" };
    }
    return null;
  }

  const from: MapLinkSource = isGoogleHost(host) ? "google" : isAppleHost(host) ? "apple" : "other";

  if (from === "google") {
    // The place's own pin: !3d<lat>!4d<lng>. The `@lat,lng` of a place page is only where the map is looking.
    const pin = decoded.match(new RegExp(`!3d(${NUM})!4d(${NUM})`));
    if (pin && valid(Number(pin[1]), Number(pin[2]))) return { lat: Number(pin[1]), lng: Number(pin[2]), from };
  }
  for (const key of from === "apple" ? ["ll", "coordinate", "sll", "q", "daddr", "address"] : ["q", "query", "ll", "destination", "daddr", "center", "sll", "coordinate", "ll"]) {
    const hit = pair(q.get(key));
    if (hit) return { lat: hit[0], lng: hit[1], from };
  }
  const at = decoded.match(new RegExp(`@(${NUM}),(${NUM})`));
  if (at && valid(Number(at[1]), Number(at[2]))) return { lat: Number(at[1]), lng: Number(at[2]), from };
  // Any other parameter holding a pair, then a pair in the path (`/maps/place/48.85,2.29`, `/place/48.85+2.29`).
  for (const v of q.values()) {
    const hit = pair(v);
    if (hit) return { lat: hit[0], lng: hit[1], from };
  }
  const inPath = decoded.match(new RegExp(`/(${NUM})[,+](${NUM})(?:[/?#]|$)`));
  if (inPath && valid(Number(inPath[1]), Number(inPath[2]))) return { lat: Number(inPath[1]), lng: Number(inPath[2]), from };
  return null;
}

// ---------- short links ----------

/** Hosts whose links are only an address for another page: no coordinates in them, a redirect to follow. */
const SHORT_HOSTS = ["maps.app.goo.gl", "goo.gl", "g.co", "surl.amap.com", "a.amap.com", "c.amap.com", "maps.apple"];

/** Does this link need its redirect followed to learn where it points? */
export function isShortMapLink(text: string): boolean {
  const u = parseUrl(linkIn(text) ?? "");
  if (!u || u.protocol !== "https:") return false;
  const h = u.hostname.toLowerCase();
  if (h === "goo.gl") return u.pathname.startsWith("/maps");
  if (h === "g.co") return u.pathname.startsWith("/kgs");
  return SHORT_HOSTS.includes(h);
}

/**
 * May the Worker fetch this address while resolving a short link? Only https, the default port, no credentials, and a host that is
 * a known map service. Checked at every hop, so a redirect can never lead somewhere else.
 */
export function redirectTarget(raw: string): URL | null {
  const u = parseUrl(raw);
  if (!u || u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return null;
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  if (SHORT_HOSTS.includes(h)) return u;
  if (h === "maps.apple.com" || isAmapHost(h)) return u;
  // Google: its maps pages and its consent page (which carries the real address in `continue`), on any country domain.
  if (/^((www|maps|consent)\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h)) return u;
  return null;
}
