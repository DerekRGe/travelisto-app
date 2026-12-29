// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeCacheStorage, installFakeCaches } from "@/test/fake-caches";
import { onContentReset } from "./content-urls";
import { runtimeCaching } from "./sw-cache-rules";
import {
  cacheFor,
  clearOfflineTickets,
  clearPrivateOfflineData,
  keepTicketsOffline,
  lastSaved,
  type OfflineRequest,
  offlineTicketCount,
  pruneRoleContent,
  PRIVATE_PLAN_CACHE,
  PHOTO_CACHE_MAX,
  saveForOffline,
  setKeepTicketsOffline,
  tilesFor,
} from "./offline";

let caches: FakeCacheStorage;

beforeEach(() => {
  caches = installFakeCaches();
  localStorage.clear();
});

async function seedPrivate() {
  await (await caches.open("private-tickets-v2")).put("/api/attachments/a1", new Response("ticket"));
  await (await caches.open("tickets")).put("/api/attachments/old", new Response("legacy ticket"));
  await (await caches.open(PRIVATE_PLAN_CACHE)).put("/api/plan/private", new Response("{}"));
  await (await caches.open("content-traveler")).put("/content/content.json", new Response("{}"));
}

describe("M6: removing offline tickets", () => {
  it("removes only the tickets and keeps the private plan and the public plan", async () => {
    await seedPrivate();
    expect(await offlineTicketCount()).toBe(2);
    await clearOfflineTickets();
    expect(await offlineTicketCount()).toBe(0);
    expect(caches.urls(PRIVATE_PLAN_CACHE)).toHaveLength(1);
    expect(caches.urls("content-traveler")).toHaveLength(1);
  });

  it("account clean-up (sign-out, account change) still removes tickets and the private plan", async () => {
    await seedPrivate();
    await clearPrivateOfflineData();
    expect(await offlineTicketCount()).toBe(0);
    expect(await caches.has(PRIVATE_PLAN_CACHE)).toBe(false);
    expect(await caches.has("content-traveler")).toBe(false);
  });
});

// ---- M5: verified offline saves ----
const OFM = "https://tiles.openfreemap.org";
const lisbon = { lat: 39.9042, lng: 116.4074 };
const lagos = { lat: 34.3416, lng: 108.9398 };
const vectorStyle = {
  sprite: `${OFM}/sprites/ofm/ofm`,
  glyphs: `${OFM}/fonts/{fontstack}/{range}.pbf`,
  sources: { openmaptiles: { type: "vector", url: `${OFM}/planet` } },
  layers: [{ type: "symbol", layout: { "text-font": ["Noto Sans Regular"] } }],
};
const liberty = { ...vectorStyle, sources: { ...vectorStyle.sources, ne2: { type: "raster", maxzoom: 6, tiles: [`${OFM}/natural_earth/{z}/{x}/{y}.png`] } } };

/**
 * Which cache the production service worker writes a URL to: the first of its real rules (src/lib/sw-cache-rules.ts runtimeCaching,
 * the list vite.config.ts builds from) that matches a plain GET of the URL. A rule with no cache (NetworkOnly) writes nowhere.
 */
function swCacheFor(u: URL): string | undefined {
  const ctx = { url: u, sameOrigin: u.origin === window.location.origin, request: new Request(u, { method: "GET" }), event: undefined as never };
  const rule = runtimeCaching.find((r) => typeof r.urlPattern === "function" && (r.method === undefined || r.method === "GET") && r.urlPattern(ctx));
  return rule?.options?.cacheName ?? undefined;
}

function bodyFor(u: URL): unknown {
  if (u.pathname === "/styles/liberty") return liberty;
  if (u.pathname.startsWith("/styles/")) return vectorStyle;
  if (u.pathname === "/planet") return { tiles: [`${OFM}/planet/v1/{z}/{x}/{y}.pbf`], maxzoom: 14 };
  return { ok: true };
}

/**
 * A stand-in for the production service worker: answers every fetch. The page writes the cache
 * itself and waits for the write (a Workbox write can't be waited for). `fail` answers 503 (nothing cached); `dropFromCache` answers 200
 * but the write to the cache fails (quota, eviction).
 */
function fakeServiceWorker(opts: { fail?: (url: string) => boolean; dropFromCache?: (url: string) => boolean; hang?: boolean; body?: (url: URL) => unknown } = {}) {
  const fetched: string[] = [];
  const dropped = new Set<string>();
  caches.onPut = (u) => {
    if (dropped.has(u)) throw new DOMException("quota", "QuotaExceededError");
  };
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    fetched.push(u.href);
    if (opts.hang)
      return new Promise<Response>((_, reject) => {
        const stop = () => reject(new DOMException("aborted", "AbortError"));
        if (init?.signal?.aborted) stop();
        else init?.signal?.addEventListener("abort", stop);
      });
    if (opts.fail?.(u.href)) return new Response("no", { status: 503 });
    const body = JSON.stringify(opts.body?.(u) ?? bodyFor(u));
    const name = swCacheFor(u);
    if (name && opts.dropFromCache?.(u.href)) dropped.add(u.href);
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  });
  return { fetched, spy };
}

const req = (extra: Partial<OfflineRequest> = {}): OfflineRequest => ({ points: [lisbon, lagos], traveler: true, photos: ["/api/img/abc-t.webp"], ...extra });
const noop = () => {};

describe("M5: saveForOffline reports only what is really in the cache", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "serviceWorker", { value: { controller: {} }, configurable: true });
  });
  afterEach(() => vi.restoreAllMocks());

  it("a full save is complete, counts verified files, and survives a reload", async () => {
    fakeServiceWorker();
    const rec = await saveForOffline(req({ tickets: ["/api/attachments/a1"] }), noop);
    expect(rec.status).toBe("complete");
    expect(rec.failed).toBe(0);
    expect(rec.files).toBe(rec.total);
    expect(rec.groups.tiles?.total).toBeGreaterThan(tilesFor([lisbon, lagos]).length); // vector tiles + the fallback style's raster ones
    expect(rec.groups.tickets).toEqual({ total: 1, missing: 0 });
    expect(caches.urls("private-tickets-v2")).toHaveLength(1);
    expect(lastSaved()).toEqual(rec);
  });

  it("a style that fails to load makes the save partial instead of being skipped", async () => {
    fakeServiceWorker({ fail: (u) => u === `${OFM}/styles/dark` });
    const rec = await saveForOffline(req(), noop);
    expect(rec.status).toBe("partial");
    expect(rec.groups.styles).toEqual({ total: 3, missing: 1 });
    expect(rec.missing).toContain(`${OFM}/styles/dark`);
  });

  it("a TileJSON that fails counts the tiles it should have listed as missing", async () => {
    fakeServiceWorker({ fail: (u) => u === `${OFM}/planet` });
    const rec = await saveForOffline(req(), noop);
    expect(rec.status).toBe("partial");
    expect(rec.groups.tilejson).toEqual({ total: 1, missing: 1 });
    expect(rec.groups.tiles?.missing).toBe(tilesFor([lisbon, lagos]).length);
    expect(rec.failed).toBeGreaterThanOrEqual(tilesFor([lisbon, lagos]).length);
  });

  it("recovers dependencies from a style that failed during initial discovery", async () => {
    const uniqueStyle = {
      ...vectorStyle,
      sprite: `${OFM}/sprites/recovered/recovered`,
      glyphs: `${OFM}/fonts/Recovered/{fontstack}/{range}.pbf`,
    };
    let styleAttempts = 0;
    const sw = fakeServiceWorker({
      fail: (u) => u === `${OFM}/styles/dark` && styleAttempts++ === 0,
      body: (u) => (u.pathname === "/styles/dark" ? uniqueStyle : undefined),
    });
    const rec = await saveForOffline(req(), noop);
    expect(rec.status).toBe("complete");
    expect(sw.fetched).toContain(`${OFM}/sprites/recovered/recovered.json`);
    expect(sw.fetched).toContain(`${OFM}/fonts/Recovered/Noto%20Sans%20Regular/0-255.pbf`);
    const mapCache = await caches.open("map-tiles");
    expect(await mapCache.match(`${OFM}/sprites/recovered/recovered.json`)).toBeTruthy();
    expect(await mapCache.match(`${OFM}/fonts/Recovered/Noto%20Sans%20Regular/0-255.pbf`)).toBeTruthy();
  });

  it("recovers tile URLs from a TileJSON that failed during initial discovery", async () => {
    const recoverable = `${OFM}/recoverable-planet`;
    const tileKey = tilesFor([{ lat: 0, lng: 0 }]).find((key) => key.startsWith("14/"))!;
    const tile = `${OFM}/recovered-tiles/${tileKey}.pbf`;
    let tileJsonAttempts = 0;
    const sw = fakeServiceWorker({
      fail: (u) => u === recoverable && tileJsonAttempts++ === 0,
      body: (u) => {
        if (u.pathname === "/styles/dark")
          return { ...vectorStyle, sources: { ...vectorStyle.sources, recovered: { type: "vector", url: recoverable } } };
        if (u.href === recoverable) return { tiles: [`${OFM}/recovered-tiles/{z}/{x}/{y}.pbf`], maxzoom: 14 };
        return undefined;
      },
    });
    const rec = await saveForOffline(req({ points: [{ lat: 0, lng: 0 }] }), noop);
    expect(rec.status).toBe("complete");
    expect(sw.fetched).toContain(recoverable);
    expect(sw.fetched).toContain(tile);
    expect(await (await caches.open("map-tiles")).match(tile)).toBeTruthy();
  });

  it("a response the service worker didn't keep is missing, even though the fetch succeeded", async () => {
    const dropped = (u: string) => u.includes("/planet/v1/14/");
    const sw = fakeServiceWorker({ dropFromCache: dropped });
    const rec = await saveForOffline(req(), noop);
    const z14 = tilesFor([lisbon, lagos]).filter((k) => k.startsWith("14/")).length;
    expect(rec.status).toBe("partial");
    expect(rec.groups.tiles?.missing).toBe(z14);
    expect(rec.files).toBe(rec.total - z14);
    // It tried those again once before giving up.
    expect(sw.fetched.filter(dropped)).toHaveLength(z14 * 2);
  });

  it("a slow cache write is not reported complete until the write resolves", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const sw = fakeServiceWorker();
      // The service worker answers, then writes its copy: the photo cache takes 6 s per write, past the old checks (0/300/1200 ms, then one retry pass).
      const inner = sw.spy.getMockImplementation()!;
      sw.spy.mockImplementation(async (input, init) => {
        const res = await inner(input, init);
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
        const name = swCacheFor(u);
        if (name) setTimeout(() => void caches.open(name).then((c) => c.put(u.href, new Response("{}"))), 0);
        return res;
      });
      caches.onPut = (u) => (u.includes("/api/img/") ? new Promise((r) => setTimeout(r, 6000)) : undefined);
      let done = false;
      const run = saveForOffline(req(), noop).then((r) => ((done = true), r));
      await vi.advanceTimersByTimeAsync(4000);
      expect(done).toBe(false);
      for (let i = 0; i < 40 && !done; i++) await vi.advanceTimersByTimeAsync(500);
      expect((await run).status).toBe("complete");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a large save leaves the photo cache within its entry limit", async () => {
    fakeServiceWorker();
    const photos = Array.from({ length: PHOTO_CACHE_MAX + 50 }, (_, i) => `/api/img/p${i}-t.webp`);
    await saveForOffline(req({ photos }), noop);
    expect(caches.urls("photos").length).toBeLessThanOrEqual(PHOTO_CACHE_MAX);
  });

  it("failed ticket downloads are reported", async () => {
    fakeServiceWorker({ fail: (u) => u.includes("/api/attachments/") });
    const rec = await saveForOffline(req({ tickets: ["/api/attachments/a1"] }), noop);
    expect(rec.status).toBe("partial");
    expect(rec.groups.tickets).toEqual({ total: 1, missing: 1 });
  });

  it("nothing saved (offline) is a failure, not a success", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const rec = await saveForOffline(req(), noop);
    expect(rec.status).toBe("failed");
    expect(rec.files).toBe(0);
  });

  it("'Retry missing' fetches only what's missing and then completes", async () => {
    fakeServiceWorker({ dropFromCache: (u) => u.includes("/planet/v1/14/") });
    const first = await saveForOffline(req(), noop);
    vi.restoreAllMocks();
    const sw = fakeServiceWorker();
    const rec = await saveForOffline(req({ onlyMissing: true }), noop);
    expect(rec.status).toBe("complete");
    // The styles and TileJSON are read again to list the files; everything else fetched was missing.
    const listing = sw.fetched.filter((u) => u.includes("/styles/") || u === `${OFM}/planet`);
    expect(sw.fetched.length - listing.length).toBe(first.failed);
  });

  it("a stopped save is recorded as partial and interrupted", async () => {
    const ac = new AbortController();
    fakeServiceWorker();
    const run = saveForOffline(req(), (done) => done === 5 && ac.abort(), ac.signal);
    await expect(run).rejects.toThrow("aborted");
    expect(lastSaved()).toMatchObject({ status: "partial", interrupted: true });
  });

  it("a save cut off by closing the page shows as interrupted after reload", async () => {
    fakeServiceWorker({ hang: true });
    const ac = new AbortController();
    const run = saveForOffline(req(), noop, ac.signal);
    await Promise.resolve();
    // A new page load: a fresh module, with the old page's marker still in localStorage.
    vi.resetModules();
    const fresh = await import("./offline");
    expect(fresh.lastSaved()).toMatchObject({ status: "partial", interrupted: true });
    ac.abort();
    await run.catch(() => {});
  });

  it("an old (unverified) record isn't shown as a verified save", () => {
    localStorage.setItem("fx27:offline-saved:v1", JSON.stringify({ at: "2026-10-01T00:00:00Z", files: 900, failed: 0 }));
    expect(lastSaved()).toMatchObject({ status: "unverified", files: 900 });
  });

  it("removing tickets drops them from the record, so it doesn't stay partial for them", async () => {
    fakeServiceWorker({ fail: (u) => u.includes("/api/attachments/") });
    await saveForOffline(req({ tickets: ["/api/attachments/a1"] }), noop);
    await clearOfflineTickets();
    expect(lastSaved()).toMatchObject({ status: "complete", failed: 0 });
    expect(lastSaved()?.groups.tickets).toBeUndefined();
  });
});

describe("Privacy: an account change during a save", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "serviceWorker", { value: { controller: {} }, configurable: true });
  });
  afterEach(() => vi.restoreAllMocks());

  it("clearPrivateOfflineData stops a running save; no ticket or private group comes back", async () => {
    // Tickets answer only when released, so the clear happens mid-save.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sw = fakeServiceWorker();
    const inner = sw.spy.getMockImplementation()!;
    let ticketAsked = false;
    sw.spy.mockImplementation(async (input, init) => {
      if (String(input).includes("/api/attachments/")) {
        ticketAsked = true;
        await gate;
      }
      return inner(input, init);
    });
    const run = saveForOffline(req({ tickets: ["/api/attachments/a1", "/api/attachments/a2"] }), noop);
    await vi.waitFor(() => expect(ticketAsked).toBe(true), { timeout: 5000 });
    await clearPrivateOfflineData();
    release();
    await expect(run).rejects.toThrow("aborted");
    await new Promise((r) => setTimeout(r, 30));
    expect(caches.urls("private-tickets-v2")).toHaveLength(0);
    expect(caches.urls(PRIVATE_PLAN_CACHE)).toHaveLength(0);
    const rec = lastSaved();
    expect(rec?.groups.tickets).toBeUndefined();
    expect(rec?.groups.private).toBeUndefined();
  });

  it("a save cut off by a clean-up records the plan as missing, and leaves the next account's plan alone", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sw = fakeServiceWorker();
    const inner = sw.spy.getMockImplementation()!;
    let ticketAsked = false;
    sw.spy.mockImplementation(async (input, init) => {
      if (String(input).includes("/api/attachments/")) {
        ticketAsked = true;
        await gate;
      }
      return inner(input, init);
    });
    const run = saveForOffline(req({ tickets: ["/api/attachments/a1"] }), noop);
    await vi.waitFor(() => expect(ticketAsked).toBe(true), { timeout: 5000 });
    await clearPrivateOfflineData();
    // The next account has already loaded its own plan by the time the old save winds down.
    await (await caches.open("content-traveler")).put("/content/content.json", new Response("{}"));
    release();
    await expect(run).rejects.toThrow("aborted");
    const rec = lastSaved();
    expect(rec?.groups.content?.total).toBeGreaterThan(0);
    expect(rec?.groups.content?.missing).toBe(rec?.groups.content?.total);
    expect(caches.urls("content-traveler")).toHaveLength(1);
  });

  it("forgets this device's 'keep tickets' choice, so the next traveler doesn't inherit it", async () => {
    setKeepTicketsOffline(true);
    await clearPrivateOfflineData();
    expect(keepTicketsOffline()).toBe(false);
  });

  it("a save stopped while it's still listing files is partial, not failed", async () => {
    fakeServiceWorker({ hang: true });
    const ac = new AbortController();
    const run = saveForOffline(req(), noop, ac.signal);
    await Promise.resolve();
    ac.abort();
    await expect(run).rejects.toThrow("aborted");
    expect(lastSaved()).toMatchObject({ status: "partial", interrupted: true });
  });
});

describe("M5: map coverage", () => {
  it("covers zoom 7 over the whole route (no gap between the overview and street tiles)", () => {
    const zooms = new Set(tilesFor([lisbon, lagos]).map((k) => Number(k.split("/")[0])));
    for (let z = 4; z <= 14; z++) expect(zooms.has(z), `zoom ${z}`).toBe(true);
  });

  it("covers the line of a ground leg between cities at z8–10, without exploding the count", () => {
    const without = tilesFor([lisbon, lagos]);
    const withLeg = tilesFor([lisbon, lagos], [[lisbon, lagos]]);
    const midway = { lat: (lisbon.lat + lagos.lat) / 2, lng: (lisbon.lng + lagos.lng) / 2 };
    const key = (p: typeof midway, z: number) => {
      const r = (p.lat * Math.PI) / 180;
      return `${z}/${Math.floor(((p.lng + 180) / 360) * 2 ** z)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z)}`;
    };
    for (const z of [8, 9, 10]) {
      expect(without).not.toContain(key(midway, z));
      expect(withLeg).toContain(key(midway, z));
      // A one-tile buffer each side of the line.
      const [, x, y] = key(midway, z).split("/").map(Number);
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) expect(withLeg).toContain(`${z}/${x + dx}/${y + dy}`);
    }
    // ~900 km of rail: a couple of hundred tiles, not thousands.
    expect(withLeg.length - without.length).toBeLessThan(300);
  });
});

describe("photos cache", () => {
  it("PHOTO_CACHE_MAX matches the service worker's photos cache", async () => {
    const photos = runtimeCaching.find((r) => r.options?.cacheName === "photos");
    expect(photos?.options?.expiration?.maxEntries).toBe(PHOTO_CACHE_MAX);
  });

  it("the test's reading of the service worker's routes is the real one", () => {
    const at = (path: string) => swCacheFor(new URL(path, window.location.origin));
    expect(swCacheFor(new URL("https://tiles.openfreemap.org/styles/liberty"))).toBe("map-styles");
    expect(swCacheFor(new URL("https://tiles.openfreemap.org/planet/v1/1/2/3.pbf"))).toBe("map-tiles");
    expect(at("/content/family.json")).toBe("content-family");
    expect(at("/content/content.json")).toBe("content-traveler");
    expect(at("/api/plan/private")).toBe("private-plan");
    expect(at("/api/img/abc-t.webp")).toBe("photos");
    expect(at("/api/attachments/a1")).toBeUndefined();
  });
});

describe("F02: role-sensitive plan caches", () => {
  async function seedPlan() {
    await (await caches.open("content-traveler")).put("/content/pages.json", new Response("[traveler]"));
    await (await caches.open("content-family")).put("/content/family.json", new Response("{family}"));
    await (await caches.open("content")).put("/content/pages.json", new Response("[old]"));
  }
  const cleared = async () => (await (await caches.open("content-cleared")).match("/cleared"))?.text();

  it("sign-out and an account change clear both plans and the old cache, and record the time", async () => {
    await seedPlan();
    await clearPrivateOfflineData();
    for (const c of ["content-traveler", "content-family", "content"]) expect(await caches.has(c)).toBe(false);
    expect(Number(await cleared())).toBeGreaterThan(0);
  });

  it("a family member keeps theirs", async () => {
    await seedPlan();
    await clearPrivateOfflineData({ keepFamilyPlan: true });
    expect(await caches.has("content-traveler")).toBe(false);
    expect(caches.urls("content-family")).toHaveLength(1);
  });

  it("the memory copy resets after the clean-up", async () => {
    const reset = vi.fn();
    onContentReset(reset);
    await clearPrivateOfflineData();
    expect(reset).toHaveBeenCalled();
  });

  it("start-up pruning follows the remembered role, and leaves the old cache to the service worker's move", async () => {
    await seedPlan();
    await pruneRoleContent(); // nobody remembered
    expect(await caches.has("content-traveler")).toBe(false);
    expect(await caches.has("content-family")).toBe(false);

    await seedPlan();
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { role: "family" } }));
    await pruneRoleContent();
    expect(await caches.has("content-traveler")).toBe(false);
    expect(caches.urls("content")).toHaveLength(1); // the service worker moves it, then deletes it
    expect(caches.urls("content-family")).toHaveLength(1);

    // "View as family" is not the traveler's role: their copy stays.
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { role: "traveler" } }));
    localStorage.setItem("fx27:view-as-family", "1");
    await seedPlan();
    await pruneRoleContent();
    expect(caches.urls("content-traveler")).toHaveLength(1);
    localStorage.removeItem("fx27:view-as-family");

    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { role: "traveler" } }));
    await caches.delete("content-traveler");
    await (await caches.open("content")).put("/content/pages.json", new Response("[old]"));
    await pruneRoleContent();
    expect(caches.urls("content")).toHaveLength(1);
    // Half moved (activate was killed): still kept, however much the new cache already holds. The service worker finishes it.
    await (await caches.open("content-traveler")).put("/content/content.json", new Response("{}"));
    await pruneRoleContent();
    expect(caches.urls("content")).toHaveLength(1);
  });

  it("only definitely signed out counts: blocked or corrupt storage and a v1 identity wipe nothing", async () => {
    await seedPlan();
    localStorage.setItem("fx27:identity:v2", "{corrupt");
    await pruneRoleContent();
    expect(caches.urls("content-traveler")).toHaveLength(1);
    expect(caches.urls("content-family")).toHaveLength(1);

    localStorage.clear();
    localStorage.setItem("fx27:people-state:v1", JSON.stringify({ state: { me: { email: "a@b.c", role: "traveler" } } }));
    await pruneRoleContent();
    expect(caches.urls("content-traveler")).toHaveLength(1);
    expect(caches.urls("content-family")).toHaveLength(1);

    localStorage.clear();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    await pruneRoleContent();
    expect(caches.urls("content-traveler")).toHaveLength(1);
  });

  it("marks the plan missing in the save record after a clean-up, rather than claiming it's saved", async () => {
    localStorage.setItem("fx27:offline-saved:v2", JSON.stringify({ at: "x", status: "complete", files: 8, total: 8, failed: 0, groups: { content: { total: 2, missing: 0 }, tiles: { total: 6, missing: 0 } }, missing: [] }));
    await clearPrivateOfflineData();
    const rec = lastSaved();
    expect(rec?.status).toBe("partial");
    expect(rec?.groups.content?.missing).toBe(2);
  });

  it("the family plan is saved to the family cache, without pages", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { role: "family" } }));
    expect(cacheFor({ url: "/content/es-MX/family.json", group: "content" })).toBe("content-family");
    expect(cacheFor({ url: "/content/content.json", group: "content" })).toBe("content-traveler");
  });
});
