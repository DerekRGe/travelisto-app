/**
 * The Worker's map search: a place's name or an address in, one pair of WGS-84 coordinates out when exactly one place is meant
 * (roadmap O.10e, O.10f; docs/development/architecture.md section 9, rows 15 and 22).
 *
 * By default it asks OpenStreetMap's public Nominatim, within its usage policy (operations.osmfoundation.org/policies/nominatim/):
 *   - at most one request a second across the deployment: `geocode_last_at` in `platform_meta` is claimed with a conditional write before
 *     every request, and a request made inside the gap waits for it (`timing.gapMs`);
 *   - a User-Agent that names the app generically and carries nothing about anyone (`USER_AGENT`);
 *   - every answer is stored (`geocode:1:<hash>` in `platform_meta`), a miss and an ambiguous answer too, so the same question is never
 *     asked twice. The key is a hash of the endpoint and the normalised question: no place name or address is kept in the cache;
 *   - no bulk use: at most `MAX_REQUESTS_PER_TICK` requests in one 5-minute tick, and the callers look at a few rows per trip;
 *   - a refusal (403, 429 or a 5xx) pauses the deployment's lookups for an hour (`geocode_pause_until`).
 *
 * Settings (docs/hosting/configuration.md): `GEOCODER=off` switches it off; `GEOCODER_URL` is a Nominatim-compatible endpoint (https, WGS-84)
 * that replaces the public one. `DEV_NO_OUTBOUND=1` (the local preview) switches it off too. Nominatim answers in WGS-84, the datum
 * the plan stores, also where a map service shifts its own (OpenStreetMap is not shifted), so no GCJ-02 conversion is applied here; an endpoint that answers in
 * GCJ-02 must not be set as `GEOCODER_URL`. (A map LINK from Amap is converted, src/shared/map-link.ts.)
 *
 * Every call goes through `log.outbound` with a timeout. Never throws for a refused or failed lookup: it answers `unavailable`, and the
 * caller tries again on a later tick.
 */
import { d1Defer, d1Room } from "./d1-budget";
import type { Env } from "./env";
import { log } from "./log";

const PUBLIC_ENDPOINT = "https://nominatim.openstreetmap.org/";
/** Generic on purpose: the app's name, no trip, no person, no address (Nominatim asks for an identifying agent, and nothing more). */
export const USER_AGENT = "Travelisto trip planner (self-hosted)";
const TIMEOUT_MS = 5000;
export const MAX_REQUESTS_PER_TICK = 4;
const PAUSE_MS = 60 * 60_000;
/** How many candidates a search asks for, and how close (metres) they must all be to the first one to count as one place. */
const LIMIT = 5;
const SAME_PLACE_M = 200;
const CACHE_PREFIX = "geocode:1:";
const LAST_AT = "geocode_last_at";
const PAUSE_UNTIL = "geocode_pause_until";

/** Tests replace the sleep and read the gap; nothing else touches it. */
export const timing = { gapMs: 1100, sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

export type GeoAnswer = { kind: "one"; lat: number; lng: number } | { kind: "none" } | { kind: "many" } | { kind: "unavailable"; reason: "off" | "budget" | "tick_limit" | "paused" | "busy" | "failed" };

/** The endpoint the deployment uses, or null when the lookup is switched off. */
export function geocoderEndpoint(env: Pick<Env, "GEOCODER" | "GEOCODER_URL" | "DEV_NO_OUTBOUND">): URL | null {
  if (env.GEOCODER?.trim().toLowerCase() === "off" || env.DEV_NO_OUTBOUND?.trim() === "1") return null;
  const raw = env.GEOCODER_URL?.trim();
  try {
    const u = new URL(raw || PUBLIC_ENDPOINT);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

const normalise = (q: string) => q.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

async function keyOf(endpoint: URL, q: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${endpoint.origin}${endpoint.pathname}\n${q}`));
  return CACHE_PREFIX + [...new Uint8Array(bytes)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const metaStmt = (env: Env, key: string, value: string) =>
  env.DB.prepare("INSERT INTO platform_meta (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").bind(key, value, new Date().toISOString());

/** Metres between two points. */
function metres(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * rad) / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(((b[1] - a[1]) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/**
 * What a Nominatim answer means: nothing, one place, or several. Candidates that sit within `SAME_PLACE_M` of the first are one place
 * (OpenStreetMap often holds a venue as a building and as a point). `null`: the answer is not a list of places.
 */
export function readAnswer(body: unknown): Exclude<GeoAnswer, { kind: "unavailable" }> | null {
  if (!Array.isArray(body)) return null;
  const points: [number, number][] = [];
  for (const r of body.slice(0, LIMIT)) {
    const lat = Number((r as { lat?: unknown })?.lat);
    const lng = Number((r as { lon?: unknown })?.lon);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) points.push([lat, lng]);
  }
  if (!points.length) return { kind: "none" };
  if (points.some((p) => metres(points[0], p) > SAME_PLACE_M)) return { kind: "many" };
  return { kind: "one", lat: Number(points[0][0].toFixed(6)), lng: Number(points[0][1].toFixed(6)) };
}

const parseCached = (v: string): Exclude<GeoAnswer, { kind: "unavailable" }> | null => {
  try {
    const o = JSON.parse(v) as { r?: string; lat?: number; lng?: number };
    if (o.r === "one" && Number.isFinite(o.lat) && Number.isFinite(o.lng)) return { kind: "one", lat: o.lat!, lng: o.lng! };
    if (o.r === "none" || o.r === "many") return { kind: o.r };
  } catch {
    /* an unreadable entry is asked again */
  }
  return null;
};

const askedThisTick = new WeakMap<D1Database, number>();

/**
 * One question to the map search. Cached answers cost one read of the shared database and no request. `env` is the tick's metered one,
 * so the lookups stay inside the per-invocation budget (worker/d1-budget.ts): without room, nothing is asked and the work is deferred.
 */
export async function geocode(env: Env, question: string): Promise<GeoAnswer> {
  const endpoint = geocoderEndpoint(env);
  if (!endpoint) return { kind: "unavailable", reason: "off" };
  const q = normalise(question);
  if (q.length < 3 || q.length > 300) return { kind: "none" };
  if (!d1Room(env, 5)) {
    d1Defer(env);
    return { kind: "unavailable", reason: "budget" };
  }
  const key = await keyOf(endpoint, q);
  const rows = (await env.DB.prepare("SELECT key, value FROM platform_meta WHERE key IN (?,?,?)").bind(key, LAST_AT, PAUSE_UNTIL).all<{ key: string; value: string }>()).results;
  const meta = new Map(rows.map((r) => [r.key, r.value]));
  const cached = meta.has(key) ? parseCached(meta.get(key)!) : null;
  if (cached) return cached;

  if (Number(meta.get(PAUSE_UNTIL) ?? 0) > Date.now()) return { kind: "unavailable", reason: "paused" };
  const asked = askedThisTick.get(env.DB) ?? 0;
  if (asked >= MAX_REQUESTS_PER_TICK) return { kind: "unavailable", reason: "tick_limit" };

  // Claim the next second: the write only lands if nobody else has made a request since we read the time of the last one.
  const last = meta.get(LAST_AT) ?? null;
  const wait = Math.max(0, Number(last ?? 0) + timing.gapMs - Date.now());
  if (wait > 0) await timing.sleep(Math.min(wait, timing.gapMs));
  const claimed = await env.DB.prepare(
    `INSERT INTO platform_meta (key,value,updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at WHERE platform_meta.value IS ?`,
  )
    .bind(LAST_AT, String(Date.now()), new Date().toISOString(), last)
    .run();
  if (!claimed.meta.changes) return { kind: "unavailable", reason: "busy" };
  askedThisTick.set(env.DB, asked + 1);

  const url = new URL("search", endpoint.pathname.endsWith("/") ? endpoint : new URL(`${endpoint.pathname}/`, endpoint));
  url.search = new URLSearchParams({ format: "jsonv2", limit: String(LIMIT), q: question.trim() }).toString();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await log.outbound(endpoint.hostname, () => fetch(url, { signal: ctl.signal, headers: { "user-agent": USER_AGENT, accept: "application/json" } }), { target: "geocoder" });
  } catch {
    clearTimeout(timer);
    return { kind: "unavailable", reason: "failed" };
  }
  try {
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      await res.body?.cancel().catch(() => {});
      await metaStmt(env, PAUSE_UNTIL, String(Date.now() + PAUSE_MS)).run();
      return { kind: "unavailable", reason: "paused" };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { kind: "unavailable", reason: "failed" };
    }
    const answer = readAnswer(await res.json().catch(() => null));
    if (!answer) return { kind: "unavailable", reason: "failed" };
    await metaStmt(env, key, JSON.stringify(answer.kind === "one" ? { r: "one", lat: answer.lat, lng: answer.lng } : { r: answer.kind })).run();
    return answer;
  } catch {
    return { kind: "unavailable", reason: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
