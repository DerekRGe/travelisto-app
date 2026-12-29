/**
 * "Save for offline": warm the service worker's caches so the plan and maps work
 * without a connection abroad. The app shell and every page's code are already
 * precached by the service worker (vite.config.ts); this adds the plan content,
 * both map styles with their sprites and Latin glyphs, and the map tiles around
 * every place we have (street level) plus an overview of the whole route.
 *
 *   const r = await saveForOffline({ points, corridors, tickets, traveler, photos }, (done, total) => …)
 *   r.status   // "complete" | "partial" | "failed", kept in localStorage (lastSaved())
 *   await saveForOffline({ …same, onlyMissing: true }, …)   // "Retry missing"
 *
 * Fetches go through the service worker, whose runtime caching (CacheFirst for
 * tiles.openfreemap.org) keeps them. Without an active service worker (first
 * visit, local dev) nothing would be kept, so it refuses.
 *
 * A fetch that answered is not proof the file is offline: the service worker writes its
 * cache after responding, and can refuse or evict an entry. So every file belongs to an
 * asset group with the Cache Storage cache it must end up in (ASSET_CACHE), and the
 * result counts only the files found in that cache afterwards. A style or TileJSON that
 * fails to load can't list its sprites, glyphs or tiles; those count as missing too, so
 * a broken manifest can never read as "saved".
 *
 * Tickets are private, so the service worker never stores them on its own (it
 * only reads them back when the network fails). They are written to
 * TICKET_CACHE here, and only when the traveler opts in on this device.
 *
 * The travelers' part of the plan (/api/plan/private: budget, bookings, prices) has its own cache,
 * PRIVATE_PLAN_CACHE, filled by the service worker only from a 200 (family get 403). It's cleared
 * with the tickets on sign-out, on an account change, and when a family member signs in; "Remove tickets" keeps it.
 * An answer that was on its way during that clean-up is refused by the same clear time as the plan's (below).
 *
 * The plan itself differs by role, so each has its own URL and cache (CONTENT_CACHE). Sign-out and an account change
 * clear both; a family member keeps theirs. Writes that were already on their way are refused using the clear time
 * written to CLEARED_CACHE (the guards in sw-cache-rules.ts). The old shared "content" cache is moved on service
 * worker activate (public/sw-content-migrate.js).
 *
 * Trip documents (roadmap F.6) have a private cache of their own, DOCUMENTS_CACHE: each file is kept the first time it is opened
 * (src/lib/offline-documents.ts) and all of them with Save for offline, with the list of documents. The server answers their bytes
 * `private, no-cache`, so this copy is the app's to keep and to clear: it is an account group, cleared with the private plan.
 *
 * Save for offline writes each answer into its cache from the page (since H.17). For the files a clean-up deletes (the
 * plan, the private plan, tickets) those writes obey the same clean-up time, read before and after each write
 * (clearedSince, keepAnswer), so a sign-out or account change in another tab is seen here too (H.20). Map files and
 * photos are not the account's and are not deleted by a clean-up, so they are not checked against it.
 */
import { contentAudience, contentUrls, definitelySignedOut, rememberedRole, resetContentResources } from "./content-urls";
import { clientLog } from "@/lib/log";
import type { DocumentList } from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";

const OFM = "https://tiles.openfreemap.org";
const STYLES = [`${OFM}/styles/positron`, `${OFM}/styles/dark`, `${OFM}/styles/liberty`];
/** v1 records (before 2026-10-12) counted requested files, not verified ones. */
const LEGACY_RECORD_KEY = `${tripSettings().storagePrefix}:offline-saved:v1`;
const RECORD_KEY = `${tripSettings().storagePrefix}:offline-saved:v2`;
/** Set while a save runs; still there on the next load means the page closed mid-download. */
const RUNNING_KEY = `${tripSettings().storagePrefix}:offline-running:v1`;
const KEEP_TICKETS_KEY = `${tripSettings().storagePrefix}:offline-tickets:v1`;
/** Must match the attachments rule's fallback in vite.config.ts. */
const TICKET_CACHE = "private-tickets-v2";
const PRIVATE_CACHE_NAMES = ["tickets", TICKET_CACHE];
/** Must match the /api/plan/private rule's cacheName in vite.config.ts. */
export const PRIVATE_PLAN_CACHE = "private-plan";
export const PRIVATE_PLAN_URL = "/api/plan/private";
/** Must match the /content/ rules' cacheName in vite.config.ts. "content" is the old shared cache. */
export const CONTENT_CACHE = { traveler: "content-traveler", family: "content-family" } as const;
/** Trip documents' files and their list (roadmap F.6). The service worker never writes it; only the page does. */
export const DOCUMENTS_CACHE = "private-documents";
/** The list of documents, as kept in DOCUMENTS_CACHE: the address the app asks for it at. */
export const DOCUMENTS_LIST_URL = "/api/trip/documents";
/** When a kept document file or list was saved (a header on the kept copy): the reader says "saved 2d ago". */
export const SAVED_AT_HEADER = "x-saved-at";
const LEGACY_CONTENT_CACHE = "content";
const CLEARED_CACHE = "content-cleared";
const CLEARED_KEY = "/cleared";
const OFFLINE_CACHE_NAMES = [CONTENT_CACHE.traveler, CONTENT_CACHE.family, LEGACY_CONTENT_CACHE, "photos", "map-styles", "map-tiles", PRIVATE_PLAN_CACHE, DOCUMENTS_CACHE, ...PRIVATE_CACHE_NAMES];

/** What a saved file is for. Each group lives in one Cache Storage cache (ASSET_CACHE). */
export type AssetGroup = "content" | "private" | "styles" | "sprites" | "glyphs" | "tilejson" | "tiles" | "photos" | "tickets" | "documents";

/** The cache a saved file must end up in; the plan's depends on whose file it is. */
export const cacheFor = ({ url, group }: { url: string; group: AssetGroup }) => (group === "content" && /\/family\.json$/.test(url) ? CONTENT_CACHE.family : ASSET_CACHE[group]);

/** Must match the cacheName of each runtimeCaching rule in vite.config.ts (tickets: the attachments fallback). */
export const ASSET_CACHE: Record<AssetGroup, string> = {
  content: CONTENT_CACHE.traveler,
  private: PRIVATE_PLAN_CACHE,
  styles: "map-styles",
  sprites: "map-tiles",
  glyphs: "map-tiles",
  tilejson: "map-tiles",
  tiles: "map-tiles",
  photos: "photos",
  tickets: TICKET_CACHE,
  documents: DOCUMENTS_CACHE,
};

/** Told whenever this tab changes what the private caches hold as a whole (a save, a clean-up, "Remove offline copy"). */
const cacheListeners = new Set<() => void>();
export function onOfflineCachesChanged(l: () => void): () => void {
  cacheListeners.add(l);
  return () => void cacheListeners.delete(l);
}
const cachesChanged = () => {
  for (const l of cacheListeners) l();
};

export interface SavedRecord {
  at: string;
  /**
   * complete: every file is in its cache. partial: some are missing (see groups) or the save was
   * interrupted. failed: nothing usable (no plan content). unverified: an old record that only
   * counted requests.
   */
  status: "complete" | "partial" | "failed" | "unverified";
  /** Files found in their cache. */
  files: number;
  /** Files the save needed (including ones a failed style or TileJSON couldn't list). */
  total: number;
  /** Missing files (total − files). */
  failed: number;
  groups: Partial<Record<AssetGroup, { total: number; missing: number }>>;
  /** A sample of missing URLs, for diagnosis. */
  missing: string[];
  /** The save was stopped or the page closed before it finished. */
  interrupted?: boolean;
}

const MISSING_SAMPLE = 30;
/**
 * Must match the "photos" rule's maxEntries in vite.config.ts. Every photo in the plan (thumbnail and
 * full size) is about 160 URLs today; a save near the limit would have the service worker evict saved
 * photos, so it warns (and verification reports any that went missing).
 */
export const PHOTO_CACHE_MAX = 600;

/**
 * The entry limits of the caches the page writes into (maxEntries of the same-named rules in vite.config.ts). Workbox only
 * enforces them on its own writes, so after the page's writes each cache is trimmed back to its limit, oldest first.
 */
export const CACHE_LIMITS: Record<string, number> = { photos: PHOTO_CACHE_MAX, "map-tiles": 4000, "map-styles": 10, "content-family": 4, "content-traveler": 10 };

async function trimToLimits(names: Iterable<string>) {
  for (const name of names) {
    const limit = CACHE_LIMITS[name];
    if (limit === undefined || !(await caches.has(name))) continue;
    const cache = await caches.open(name);
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - limit))) await cache.delete(k).catch(() => false);
  }
}
/** A save is running in this page (so a RUNNING_KEY left behind belongs to it, not to a closed page). */
let active = false;
/** The running save, so an account clean-up can stop it. */
let runningSave: AbortController | null = null;
/** Bumped by clearPrivateOfflineData(): a save that started before it keeps nothing private. */
let clearEpoch = 0;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeRecord(rec: SavedRecord) {
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(rec));
  } catch {
    // Storage may be disabled; the card still shows this save's result until reload.
  }
}

/** The last save's result, as the card shows it after a reload. */
export function lastSaved(): SavedRecord | null {
  let rec = readJson<SavedRecord>(RECORD_KEY);
  if (!rec) {
    const old = readJson<{ at: string; files: number; failed: number }>(LEGACY_RECORD_KEY);
    if (old) rec = { at: old.at, status: "unverified", files: old.files, total: old.files, failed: old.failed, groups: {}, missing: [] };
  }
  const running = readJson<{ at: string }>(RUNNING_KEY);
  if (running && !active) {
    // The page closed (or crashed) mid-save: whatever was there before may be half replaced.
    return { ...(rec ?? { files: 0, total: 0, failed: 0, groups: {}, missing: [] }), at: running.at, status: "partial", interrupted: true };
  }
  return rec;
}

/** Forget a group the device no longer keeps (e.g. tickets removed), so the record doesn't claim or miss it. */
function dropGroups(drop: AssetGroup[]) {
  const rec = readJson<SavedRecord>(RECORD_KEY);
  if (!rec?.groups) return;
  const groups = { ...rec.groups };
  for (const g of drop) delete groups[g];
  const total = Object.values(groups).reduce((n, g) => n + (g?.total ?? 0), 0);
  const failed = Object.values(groups).reduce((n, g) => n + (g?.missing ?? 0), 0);
  const status = rec.status === "partial" && !rec.interrupted && failed === 0 ? "complete" : rec.status;
  const privatePath = (u: string) => u.startsWith("/api/attachments/") || u.startsWith(PRIVATE_PLAN_URL) || u.startsWith(DOCUMENTS_LIST_URL);
  writeRecord({ ...rec, groups, total, failed, files: total - failed, status, missing: rec.missing.filter((u) => !privatePath(u)) });
}

/** This device's choice to keep the tickets offline (off unless the traveler turns it on). */
export function keepTicketsOffline(): boolean {
  try {
    return localStorage.getItem(KEEP_TICKETS_KEY) === "1";
  } catch {
    return false;
  }
}

export function setKeepTicketsOffline(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEEP_TICKETS_KEY, "1");
    else localStorage.removeItem(KEEP_TICKETS_KEY);
  } catch {
    // Storage may be disabled; the toggle just won't be remembered.
  }
}

/** How many ticket files this device holds offline (including any from the old automatic cache). */
export async function offlineTicketCount(): Promise<number> {
  if (typeof caches === "undefined") return 0;
  const counts = await Promise.all(
    PRIVATE_CACHE_NAMES.map(async (name) => ((await caches.has(name)) ? (await (await caches.open(name)).keys()).length : 0)),
  ).catch(() => [0]);
  return counts.reduce((a, b) => a + b, 0);
}

export const offlineSupported = () => typeof navigator !== "undefined" && "serviceWorker" in navigator;
export const offlineReady = () => offlineSupported() && !!navigator.serviceWorker.controller;

/** Remove files that should no longer be available from a private offline cache. */
export async function removeOfflineFile(url: string): Promise<void> {
  if (typeof caches === "undefined") return;
  const absolute = new URL(url, window.location.origin).toString();
  await Promise.all(
    PRIVATE_CACHE_NAMES.map(async (name) => {
      const cache = await caches.open(name);
      await Promise.all([cache.delete(url), cache.delete(absolute)]);
    }),
  );
}

/** "Remove tickets from this phone": the ticket files only. The private plan (budget, bookings) stays. */
export async function clearOfflineTickets(): Promise<void> {
  if (typeof caches === "undefined") return;
  await Promise.all(PRIVATE_CACHE_NAMES.map((name) => caches.delete(name)));
  dropGroups(["tickets"]);
}

/** The record's plan group: its files are gone, so the card offers "Retry missing" instead of claiming they're saved. */
function markPlanMissing() {
  const rec = readJson<SavedRecord>(RECORD_KEY);
  const content = rec?.groups?.content;
  if (!rec || !content) return;
  const groups = { ...rec.groups, content: { total: content.total, missing: content.total } };
  const failed = Object.values(groups).reduce((n, g) => n + (g?.missing ?? 0), 0);
  writeRecord({ ...rec, groups, failed, files: rec.total - failed, status: rec.status === "unverified" ? rec.status : "partial" });
}

/** The clean-up time the service worker's guards read (src/lib/sw-cache-rules.ts): an answer whose request started before it is not kept. */
async function markCleared() {
  await (await caches.open(CLEARED_CACHE)).put(CLEARED_KEY, new Response(String(Date.now()))).catch(() => {});
}

/**
 * Whether an account clean-up, made in this tab or any other, happened at or after `startedAt` (H.20). It reads the
 * shared clean-up time, so a sign-out or account change in another tab is seen here too. The same rule as the service
 * worker's privatePlanGuard (sw-cache-rules.ts must stay self-contained, so it is written there again;
 * offline.crosstab.test.ts holds the two to the same answers). A time that can't be read counts as a clean-up.
 */
export async function clearedSince(startedAt: number): Promise<boolean> {
  try {
    const cleared = await (await caches.open(CLEARED_CACHE)).match(CLEARED_KEY);
    // Written as "not before" so a time that isn't a number counts as a clean-up, as it ends up in the service worker.
    return !(Number(cleared ? await cleared.text() : 0) < startedAt);
  } catch {
    return true;
  }
}

/** The groups whose caches an account clean-up deletes, so a save must not write them back after one (clearPrivateOfflineData). */
const ACCOUNT_GROUPS: ReadonlySet<AssetGroup> = new Set(["content", "private", "tickets", "documents"]);

/**
 * Whether this save may still keep a file of `group`. `allowed` is this tab's own clean-up count (instant); for the
 * account's groups the shared clean-up time is read too, against the time the save started: a save belongs to the
 * account that started it, so even a request made after another tab's clean-up keeps nothing of that account's.
 */
async function mayKeep(group: AssetGroup, guard: SaveGuard): Promise<boolean> {
  if (!guard.allowed()) return false;
  return !ACCOUNT_GROUPS.has(group) || !(await clearedSince(guard.startedAt));
}

interface SaveGuard {
  /** When the save started (Date.now()), compared with the shared clean-up time. */
  startedAt: number;
  /** False once this tab has cleaned up since the save started. */
  allowed: () => boolean;
}

async function clearContentCaches(keepFamily: boolean) {
  await Promise.all([CONTENT_CACHE.traveler, LEGACY_CONTENT_CACHE, ...(keepFamily ? [] : [CONTENT_CACHE.family])].map((name) => caches.delete(name)));
}

/**
 * Clear every traveler-only file (tickets, the private plan, the plan itself) on sign-out or when the authenticated
 * account changes, and drop the plan from memory. `keepFamilyPlan`: this device is now a family member's, whose plan stays.
 */
export async function clearPrivateOfflineData(opts: { keepFamilyPlan?: boolean } = {}): Promise<void> {
  // A save still running for the previous account must not put tickets or the private plan back.
  clearEpoch++;
  runningSave?.abort();
  // The next traveler on this device chooses for themselves.
  setKeepTicketsOffline(false);
  if (typeof caches !== "undefined") {
    // The time first, then the deletes (A4): a plan or private-plan answer already on its way can't be written back.
    await markCleared();
    await Promise.all([clearOfflineTickets(), caches.delete(PRIVATE_PLAN_CACHE), caches.delete(DOCUMENTS_CACHE), clearContentCaches(!!opts.keepFamilyPlan)]);
    dropGroups(["tickets", "private", "documents"]);
    markPlanMissing();
  }
  resetContentResources();
  cachesChanged();
}

/** Ask the service worker to finish moving the old "content" cache (a killed activate leaves it half done). */
function finishContentMigration(): Promise<boolean> {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return Promise.resolve(false);
  return new Promise((done) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => done(false), 3000);
    channel.port1.onmessage = () => {
      clearTimeout(timer);
      done(true);
    };
    sw.postMessage("migrate-content", [channel.port2]);
  });
}

/**
 * At start-up, remove plan copies this device has no right to keep (they can be left over from the old shared
 * cache). A family member holds no traveler plan and someone definitely signed out holds neither. It goes by the
 * remembered role, so "View as family" never touches the traveler's own copy. The old "content" is only removed
 * here when signed out: otherwise the service worker moves it and deletes it once every entry has moved.
 * Resolves true if an unfinished move was completed, so anything that failed can load again.
 */
export async function pruneRoleContent(): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const role = rememberedRole();
    if (role === "unknown" && !definitelySignedOut()) return false;
    const stale: string[] = role === "family" ? [CONTENT_CACHE.traveler] : role === "unknown" ? [CONTENT_CACHE.traveler, CONTENT_CACHE.family, LEGACY_CONTENT_CACHE] : [];
    await Promise.all(stale.map((name) => caches.delete(name)));
    return role !== "unknown" && (await caches.has(LEGACY_CONTENT_CACHE)) ? await finishContentMigration() : false;
  } catch {
    return false;
  }
}

/** "Remove offline copy": every offline cache (tickets included) and the saved record. */
export async function clearOfflineData(): Promise<void> {
  if (typeof caches !== "undefined") await Promise.all(OFFLINE_CACHE_NAMES.map((name) => caches.delete(name)));
  cachesChanged();
  try {
    for (const key of [RECORD_KEY, LEGACY_RECORD_KEY, RUNNING_KEY]) localStorage.removeItem(key);
  } catch {
    // Storage may be disabled; the caches were still cleared.
  }
}

// ---- slippy-map tile maths ----
const lng2x = (lng: number, z: number) => Math.floor(((lng + 180) / 360) * 2 ** z);
const lat2y = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

export interface Pt {
  lat: number;
  lng: number;
}

/** Overview zooms over the whole route's bounding box (the home map, a day spanning two cities). */
const OVERVIEW_ZOOMS = [4, 5, 6, 7];
/** Zooms along each ground leg (train, bus, car), so "where are we" works between cities. */
const CORRIDOR_ZOOMS = [8, 9, 10];

/**
 * Tile keys "z/x/y": street level (a 3×3 block at z14, the deepest zoom; MapLibre overzooms it),
 * the point's own tile at z8–13, the route's bbox at z4–7, and a line of tiles at z8–10 along each
 * ground leg in `corridors` (with a one-tile buffer). For the 2026-10-12 plan (123 places, 4 rail legs)
 * that is 929 tiles: 505 before z7 (+63) and the corridors (+361), roughly 100–120 MB. The "map-tiles"
 * cache holds 4000.
 */
export function tilesFor(points: Pt[], corridors: [Pt, Pt][] = []): string[] {
  const set = new Set<string>();
  if (!points.length) return [];
  for (const p of points) {
    for (let z = 8; z <= 14; z++) {
      const x = lng2x(p.lng, z);
      const y = lat2y(p.lat, z);
      const r = z === 14 ? 1 : 0;
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) set.add(`${z}/${x + dx}/${y + dy}`);
    }
  }
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const [s, n, w, e] = [Math.min(...lats) - 1, Math.max(...lats) + 1, Math.min(...lngs) - 1, Math.max(...lngs) + 1];
  for (const z of OVERVIEW_ZOOMS)
    for (let x = lng2x(w, z); x <= lng2x(e, z); x++) for (let y = lat2y(n, z); y <= lat2y(s, z); y++) set.add(`${z}/${x}/${y}`);
  for (const [a, b] of corridors) {
    for (const z of CORRIDOR_ZOOMS) {
      // Sample the straight line four times per tile it crosses, so no tile on it is skipped.
      const steps = Math.ceil(Math.max(Math.abs(lng2x(a.lng, z) - lng2x(b.lng, z)), Math.abs(lat2y(a.lat, z) - lat2y(b.lat, z))) * 4) + 1;
      for (let i = 0; i <= steps; i++) {
        const f = i / steps;
        const x = lng2x(a.lng + (b.lng - a.lng) * f, z);
        const y = lat2y(a.lat + (b.lat - a.lat) * f, z);
        // A tile either side: the track rarely follows the straight line exactly.
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) set.add(`${z}/${x + dx}/${y + dy}`);
      }
    }
  }
  return [...set];
}

async function json<T>(url: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return (await r.json()) as T;
}

interface Source {
  type: string;
  url?: string;
  tiles?: string[];
  maxzoom?: number;
}

interface Style {
  sprite?: string | { url: string }[];
  glyphs?: string;
  sources?: Record<string, Source>;
  layers?: { type: string; layout?: Record<string, unknown> }[];
}

interface Item {
  url: string;
  group: AssetGroup;
}

export interface OfflineRequest {
  points: Pt[];
  /** Ground legs (from, to) to cover between cities. */
  corridors?: [Pt, Pt][];
  /** Ticket URLs (/api/attachments/:id) to keep, only when the traveler opted in on this device. */
  tickets?: string[];
  /** For travelers, save a fresh list of trip documents and all the file versions it identifies. */
  includeDocuments?: boolean;
  /** Also keep the travelers' part of the plan (never for family members). */
  traveler?: boolean;
  /** The itinerary's photos (/api/img/…), stored by the service worker's "photos" cache. */
  photos?: string[];
  /** "Retry missing": fetch only the files not already in their cache. */
  onlyMissing?: boolean;
}

/**
 * Every file to keep, by group. A style or TileJSON that fails to load is still listed (so it's
 * checked, and missing); the tiles it would have listed are counted in `unresolved`.
 */
async function plan(req: OfflineRequest, signal?: AbortSignal): Promise<{ items: Item[]; unresolved: Partial<Record<AssetGroup, number>>; tileCount: number; failedManifests: string[] }> {
  const items: Item[] = [];
  const add = (group: AssetGroup, url: string) => items.push({ url, group });
  // English always (the fallback), plus the files of the language being read.
  const audience = contentAudience();
  const en = contentUrls("en", audience);
  const mine = contentUrls(undefined, audience);
  // A family member's plan is one file per language; pages.json has nothing for them.
  for (const url of new Set(audience === "family" ? [en.content, mine.content] : [en.content, en.pages, mine.content, mine.pages])) add("content", url);
  if (req.traveler) for (const url of new Set([en.private, mine.private])) add("private", url);

  const templates = new Map<string, number>(); // tile URL template → max zoom
  const failedManifests = new Set<string>();
  for (const styleUrl of STYLES) {
    add("styles", styleUrl);
    let style: Style;
    try {
      style = await json<Style>(styleUrl, signal);
    } catch {
      failedManifests.add(styleUrl);
      continue;
    }
    const sprites = typeof style.sprite === "string" ? [style.sprite] : (style.sprite ?? []).map((s) => s.url);
    for (const s of sprites) for (const sfx of ["", "@2x"]) for (const ext of [".json", ".png"]) add("sprites", `${s}${sfx}${ext}`);
    const fonts = new Set<string>();
    for (const l of style.layers ?? []) {
      const f = l.type === "symbol" ? l.layout?.["text-font"] : undefined;
      if (Array.isArray(f) && f.every((x) => typeof x === "string")) fonts.add(f.join(","));
    }
    if (style.glyphs) for (const f of fonts) for (const range of ["0-255", "256-511", "8192-8447"]) add("glyphs", style.glyphs.replace("{fontstack}", f).replace("{range}", range));
    for (const src of Object.values(style.sources ?? {})) {
      if (src.type !== "vector" && src.type !== "raster") continue;
      let tiles = src.tiles;
      let maxzoom = src.maxzoom ?? 22;
      if (!tiles && src.url) {
        // The tile URLs are versioned; read them from the same TileJSON the map uses (cached by the service worker).
        add("tilejson", src.url);
        try {
          const tj = await json<{ tiles?: string[]; maxzoom?: number }>(src.url, signal);
          tiles = tj.tiles;
          maxzoom = tj.maxzoom ?? maxzoom;
        } catch {
          failedManifests.add(src.url);
        }
      }
      for (const t of tiles ?? []) templates.set(t, Math.max(templates.get(t) ?? 0, maxzoom));
    }
  }
  const tiles = tilesFor(req.points, req.corridors);
  for (const [t, maxzoom] of templates)
    for (const key of tiles) {
      const [z, x, y] = key.split("/");
      if (Number(z) <= maxzoom) add("tiles", t.replace("{z}", z).replace("{x}", x).replace("{y}", y));
    }
  // Without a TileJSON (or any style) there's no way to name its tiles, so every one of them is missing.
  // Each failed manifest may hide a distinct set of tiles. Keep discovery incomplete per URL,
  // even if another style loaded successfully.
  const unknownSets = failedManifests.size;
  const unresolved: Partial<Record<AssetGroup, number>> = unknownSets ? { tiles: tiles.length * unknownSets } : {};
  if ((req.photos?.length ?? 0) > PHOTO_CACHE_MAX * 0.8)
    // Close to the photos cache's entry limit: raise PHOTO_CACHE_MAX in vite.config.ts.
    clientLog.warn("client.offline_cache_full", { count: req.photos?.length ?? 0 });
  for (const url of req.photos ?? []) add("photos", url);
  for (const url of req.tickets ?? []) add("tickets", url);
  const seen = new Set<string>();
  return { items: items.filter((i) => !seen.has(i.url) && seen.add(i.url)), unresolved, tileCount: tiles.length, failedManifests: [...failedManifests] };
}

function mergeItems(...lists: Item[][]): Item[] {
  const seen = new Set<string>();
  return lists.flat().filter((i) => !seen.has(i.url) && !!seen.add(i.url));
}

/** The items not found in their cache. */
async function missingFrom(items: Item[]): Promise<Item[]> {
  const byCache = new Map<string, Item[]>();
  for (const i of items) {
    const name = cacheFor(i);
    byCache.set(name, [...(byCache.get(name) ?? []), i]);
  }
  const out: Item[] = [];
  for (const [name, list] of byCache) {
    if (!(await caches.has(name))) {
      out.push(...list);
      continue;
    }
    const cache = await caches.open(name);
    const found = await Promise.all(list.map((i) => cache.match(new URL(i.url, window.location.origin).href, { ignoreVary: true }).catch(() => undefined)));
    list.forEach((i, n) => {
      if (!found[n]) out.push(i);
    });
  }
  return out;
}

/**
 * Write one answer into its cache, the way privatePlanGuard does in the service worker: checked before the write, and
 * checked again after it, since a clean-up (it writes its time first, then deletes) can fall between the two. A write
 * that lands during one is removed again.
 */
async function keepAnswer(url: string, group: AssetGroup, r: Response, guard: SaveGuard) {
  if (r.status !== 200 || !(await mayKeep(group, guard))) {
    if (r.body) await r.body.cancel().catch(() => {});
    return false;
  }
  const cache = await caches.open(cacheFor({ url, group }));
  // A document's copy says when it was saved (the reader's "saved on this device 2d ago").
  await cache.put(url, group === "documents" ? withSavedAt(r) : r);
  if (await mayKeep(group, guard)) return true;
  await cache.delete(url).catch(() => false);
  return false;
}

async function discoverDocuments(signal: AbortSignal) {
  try {
    const response = await fetch(DOCUMENTS_LIST_URL, { signal, cache: "no-store" });
    if (!response.ok) return null;
    const list = (await response.json()) as DocumentList;
    const files = list.documents.flatMap((doc) => doc.languages.flatMap(({ file }) => (file ? [file] : [])));
    return { list, files };
  } catch {
    return null;
  }
}

/** The same answer, marked with the time it was saved (SAVED_AT_HEADER). */
export function withSavedAt(r: Response, at = new Date().toISOString()): Response {
  const headers = new Headers(r.headers);
  headers.set(SAVED_AT_HEADER, at);
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}

/** Fetch through the service worker (tickets: straight into their private cache), two at a time. */
async function fetchAll(items: Item[], onProgress: (done: number, total: number) => void, signal: AbortSignal, guard: SaveGuard) {
  let done = 0;
  let next = 0;
  onProgress(0, items.length);
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const { url, group } = items[next++];
      try {
        // The page writes the cache entry itself and waits for that write: "saved" means the write resolved,
        // not that a fixed delay passed while the service worker was still busy. The service worker doesn't store
        // tickets at all, so they are fetched past its cache. Nothing of the account's is written after a clean-up
        // (account change, sign-out) in any tab, and a write that lands during one is removed again (keepAnswer).
        const r = await fetch(url, group === "tickets" || group === "documents" ? { signal, cache: "no-store" } : { signal });
        await keepAnswer(url, group, r, guard);
      } catch {
        if (signal?.aborted) return;
        // Counted by missingFrom(): only what's in the cache afterwards is saved.
      }
      onProgress(++done, items.length);
    }
  };
  // Two streams are enough to keep Wi-Fi busy without causing a memory/battery
  // spike on older phones during a large offline save.
  await Promise.all(Array.from({ length: 2 }, worker));
}

function record(items: Item[], missing: Item[], unresolved: Partial<Record<AssetGroup, number>>, interrupted: boolean): SavedRecord {
  const groups: SavedRecord["groups"] = {};
  const gone = new Set(missing.map((i) => i.url));
  for (const i of items) {
    const g = (groups[i.group] ??= { total: 0, missing: 0 });
    g.total++;
    if (gone.has(i.url)) g.missing++;
  }
  for (const [group, n] of Object.entries(unresolved) as [AssetGroup, number][]) {
    const g = (groups[group] ??= { total: 0, missing: 0 });
    g.total += n;
    g.missing += n;
  }
  const total = Object.values(groups).reduce((n, g) => n + (g?.total ?? 0), 0);
  const failed = Object.values(groups).reduce((n, g) => n + (g?.missing ?? 0), 0);
  const content = groups.content;
  // A stopped save is partial (what was there before is still there), never "failed".
  const status = interrupted ? "partial" : total - failed === 0 || (content && content.missing === content.total) ? "failed" : failed ? "partial" : "complete";
  return {
    at: new Date().toISOString(),
    status,
    files: total - failed,
    total,
    failed,
    groups,
    missing: missing.slice(0, MISSING_SAMPLE).map((i) => i.url),
    ...(interrupted ? { interrupted } : {}),
  };
}

/**
 * Save (or update) the offline copy. Resolves with the verified result, also kept for lastSaved().
 * Throws "not-ready" (no service worker yet), "insufficient-storage", or "aborted" (after recording
 * what was saved so far as partial).
 */
export async function saveForOffline(req: OfflineRequest, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<SavedRecord> {
  if (!offlineReady()) throw new Error("not-ready");
  if (active) throw new Error("busy");
  active = true;
  // Our own controller: the caller's Stop, or an account clean-up (clearPrivateOfflineData), aborts it.
  const ac = new AbortController();
  const stop = () => ac.abort();
  if (signal?.aborted) ac.abort();
  signal?.addEventListener("abort", stop);
  runningSave = ac;
  const epoch = clearEpoch;
  const privateAllowed = () => clearEpoch === epoch;
  const guard: SaveGuard = { startedAt: Date.now(), allowed: privateAllowed };
  try {
    try {
      localStorage.setItem(RUNNING_KEY, JSON.stringify({ at: new Date().toISOString() }));
    } catch {
      // Storage may be disabled; an interrupted save just won't be flagged after reload.
    }
    await navigator.storage?.persist?.().catch(() => false);
    const includeDocuments = req.traveler && req.includeDocuments;
    const documents = includeDocuments ? await discoverDocuments(ac.signal) : null;
    let { items, unresolved, tileCount, failedManifests } = await plan(req, ac.signal);
    const documentItems = documents?.files.map((file): Item => ({ group: "documents", url: file.url })) ?? [];
    items = mergeItems(items, documentItems);
    const tickets = req.tickets ?? [];
    const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
    // Tiles average roughly 110 KB; ticket sizes are unknown here, so reserve a
    // conservative 5 MB per file plus room for styles/content. Refuse to start a
    // download that is very likely to exhaust the browser's quota midway through.
    const documentBytes = documents?.files.reduce((total, file) => total + file.size, 0) ?? 0;
    const estimatedBytes = tileCount * 130_000 + tickets.length * 5_000_000 + (req.photos?.length ?? 0) * 150_000 + documentBytes + 12_000_000;
    if (estimate?.quota != null && estimate.usage != null && estimate.quota - estimate.usage < estimatedBytes * 1.15) {
      throw new Error("insufficient-storage");
    }
    const todo = req.onlyMissing ? await missingFrom(items) : items;
    await fetchAll(todo, onProgress, ac.signal, guard);
    if (failedManifests.length && !ac.signal.aborted) {
      // The first fetch pass may have warmed a manifest that failed during discovery. Reparse once
      // so its sprites, glyphs, TileJSONs, and tiles join the plan before we can report completion.
      // This is deliberately bounded to one discovery recovery pass.
      const recovered = await plan(req, ac.signal);
      items = mergeItems(items, recovered.items);
      unresolved = recovered.unresolved;
      const newlyDiscovered = await missingFrom(recovered.items);
      await fetchAll(newlyDiscovered, onProgress, ac.signal, guard);
    }
    await trimToLimits(new Set(items.map(cacheFor)));
    let missing = await missingFrom(items);
    if (missing.length && !ac.signal.aborted) {
      // One more try for what didn't make it (a dropped connection, a cache write that failed).
      await fetchAll(missing, onProgress, ac.signal, guard);
      await trimToLimits(new Set(missing.map(cacheFor)));
      missing = await missingFrom(missing);
    }
    // A clean-up in this tab, or in another one (the shared time), since the save started.
    const cleanedUp = !privateAllowed() || (await clearedSince(guard.startedAt));
    // Drop copies of tickets that have since been removed from the trip.
    if (tickets.length && !ac.signal.aborted && !cleanedUp) {
      const ticketCache = await caches.open(TICKET_CACHE);
      const keep = new Set(tickets.map((t) => new URL(t, window.location.origin).toString()));
      for (const r of await ticketCache.keys()) if (!keep.has(r.url)) await ticketCache.delete(r);
    }
    if (includeDocuments && !cleanedUp) {
      const listSaved =
        documents && !ac.signal.aborted &&
        (await keepAnswer(DOCUMENTS_LIST_URL, "documents", Response.json(documents.list), guard).catch(() => false));
      if (listSaved) {
        items.push({ group: "documents", url: DOCUMENTS_LIST_URL });
        // Prune using the same list that supplied the download URLs and was just saved.
        const docCache = await caches.open(DOCUMENTS_CACHE);
        const keep = new Set([DOCUMENTS_LIST_URL, ...documentItems.map((item) => item.url)].map((url) => new URL(url, window.location.origin).href));
        for (const r of await docCache.keys()) if (!keep.has(r.url)) await docCache.delete(r);
      } else {
        unresolved.documents = 1;
      }
    }
    let kept = items;
    if (cleanedUp) {
      // The account was cleaned up mid-save: don't record private groups at all. After a clean-up in this tab the
      // service worker may still have written the private plan, so clear again. After one in another tab, the next
      // account there may already have saved its own files, and this save's late writes were refused (keepAnswer), so nothing
      // is deleted. The plan itself isn't touched either way.
      if (!privateAllowed()) await Promise.all([...PRIVATE_CACHE_NAMES, PRIVATE_PLAN_CACHE, DOCUMENTS_CACHE].map((name) => caches.delete(name)));
      const isPrivate = (i: Item) => i.group === "private" || i.group === "tickets" || i.group === "documents";
      kept = items.filter((i) => !isPrivate(i));
      // Whatever this save found was the old account's plan, and the clean-up removed it.
      missing = [...missing.filter((i) => !isPrivate(i) && i.group !== "content"), ...kept.filter((i) => i.group === "content")];
    }
    const rec = record(kept, missing, unresolved, ac.signal.aborted);
    writeRecord(rec);
    if (ac.signal.aborted) throw new Error("aborted");
    return rec;
  } finally {
    signal?.removeEventListener("abort", stop);
    if (runningSave === ac) runningSave = null;
    active = false;
    cachesChanged();
    try {
      localStorage.removeItem(RUNNING_KEY);
    } catch {
      /* see above */
    }
  }
}

/** Rough storage use, for the card ("about 60 MB on this phone"). */
export async function storageUsedMb(): Promise<number | undefined> {
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  return est?.usage != null ? Math.round(est.usage / 1e6) : undefined;
}
