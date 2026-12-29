// @vitest-environment jsdom
/**
 * H.20 (A4, reopened by H.19): a clean-up made by ANOTHER tab of the app (sign-out or account change there) writes the
 * shared clean-up time and deletes the private files, as clearPrivateOfflineData does. This tab's in-memory clean-up
 * count does not move, so a Save for offline running here must read the shared time before and after each of its own
 * cache writes, as the service worker's privatePlanGuard does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeCacheStorage, installFakeCaches } from "@/test/fake-caches";
import { clearedSince, PRIVATE_PLAN_CACHE, saveForOffline } from "./offline";
import { privatePlanGuard } from "./sw-cache-rules";

let caches: FakeCacheStorage;
beforeEach(() => {
  caches = installFakeCaches();
  localStorage.clear();
  Object.defineProperty(navigator, "serviceWorker", { value: { controller: {} }, configurable: true });
});
afterEach(() => vi.restoreAllMocks());

const TICKETS = "private-tickets-v2";
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const pathOf = (input: RequestInfo | URL) => new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin).pathname;

/** The other tab's clean-up, on the storage both tabs share (offline.ts clearPrivateOfflineData: the time first, then the deletes). */
async function otherTabCleansUp() {
  await (await caches.open("content-cleared")).put("/cleared", new Response(String(Date.now())));
  await Promise.all(["content-traveler", "content-family", "content", PRIVATE_PLAN_CACHE, TICKETS, "tickets"].map((n) => caches.delete(n)));
}

/** Every fetch answers 200 JSON; a request whose path matches `hold` waits until released. */
function network(hold: (path: string) => boolean) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (hold(pathOf(input))) {
      held = true;
      await gate;
    }
    return new Response(JSON.stringify({ ok: true, who: "first account" }), { status: 200, headers: { "content-type": "application/json" } });
  });
  return { release, asked: () => held };
}

const request = { points: [], traveler: true, photos: [], tickets: ["/api/attachments/a1"] };

describe("H.20: a clean-up in another tab during this tab's save", () => {
  it("the private plan stays gone (H.19's reproduction)", async () => {
    const net = network((p) => p === "/api/plan/private");
    const run = saveForOffline({ points: [], traveler: true, photos: [] }, () => {}).catch(() => undefined);
    await vi.waitFor(() => expect(net.asked()).toBe(true), { timeout: 5000 });
    await tick();
    await otherTabCleansUp();
    net.release();
    await run;
    await tick(30);
    expect(caches.urls(PRIVATE_PLAN_CACHE)).toEqual([]);
  });

  it.each([
    ["the private plan", "/api/plan/private", PRIVATE_PLAN_CACHE],
    ["the travelers' plan", "/content/content.json", "content-traveler"],
    ["a ticket", "/api/attachments/a1", TICKETS],
  ])("%s answered after the clean-up is not written back, and the record doesn't claim it", async (_name, path, cache) => {
    const net = network((p) => p === path);
    const run = saveForOffline(request, () => {});
    await vi.waitFor(() => expect(net.asked()).toBe(true), { timeout: 5000 });
    await tick();
    await otherTabCleansUp();
    net.release();
    const rec = await run;
    await tick(30);
    expect(caches.urls(cache)).toEqual([]);
    expect(caches.urls(PRIVATE_PLAN_CACHE)).toEqual([]);
    expect(caches.urls(TICKETS)).toEqual([]);
    expect(caches.urls("content-traveler")).toEqual([]);
    expect(rec.groups.private).toBeUndefined();
    expect(rec.groups.tickets).toBeUndefined();
    expect(rec.groups.content?.missing).toBe(rec.groups.content?.total);
  });

  it("a ticket requested after the clean-up, in a save started before it, is not kept either", async () => {
    // The clean-up lands while the save is still listing files (the map styles): its ticket request starts afterwards.
    let struck = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (pathOf(input) === "/styles/positron" && !struck) {
        struck = true;
        await tick();
        await otherTabCleansUp();
        await tick();
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    const rec = await saveForOffline(request, () => {});
    expect(struck).toBe(true);
    expect(caches.urls(TICKETS)).toEqual([]);
    expect(caches.urls(PRIVATE_PLAN_CACHE)).toEqual([]);
    expect(rec.groups.tickets).toBeUndefined();
  });

  it.each([
    ["the private plan", PRIVATE_PLAN_CACHE],
    ["the travelers' plan", "content-traveler"],
    ["a ticket", TICKETS],
  ])("%s: a clean-up between the check and the write is caught after the write, and the entry removed", async (_name, cache) => {
    network(() => false);
    // The other tab's clean-up runs just as this page opens the cache to write (after its check passed).
    const open = caches.open.bind(caches);
    let struck = false;
    vi.spyOn(caches, "open").mockImplementation(async (name: string) => {
      if (name === cache && !struck) {
        struck = true;
        await tick();
        await otherTabCleansUp();
      }
      return open(name);
    });
    await saveForOffline(request, () => {});
    await tick(30);
    expect(struck).toBe(true);
    expect(caches.urls(cache)).toEqual([]);
  });

  it("a save started after the clean-up belongs to the next account, and is kept", async () => {
    await otherTabCleansUp();
    await tick();
    network(() => false);
    const rec = await saveForOffline(request, () => {});
    expect(rec.status).toBe("complete");
    expect(caches.urls(PRIVATE_PLAN_CACHE).length).toBeGreaterThan(0);
    expect(caches.urls(TICKETS)).toHaveLength(1);
    expect(caches.urls("content-traveler").length).toBeGreaterThan(0);
    expect(rec.groups.private?.missing).toBe(0);
    expect(rec.groups.tickets).toEqual({ total: 1, missing: 0 });
  });
});

describe("H.20: the page and the service worker apply the same clean-up rule", () => {
  // sw-cache-rules.ts must stay self-contained (Workbox serializes its functions by source), so the rule is written
  // twice; this holds the two to the same answer on the same inputs.
  const started = 1_700_000_000_000;
  it.each([
    ["no clean-up yet", undefined],
    ["a clean-up before the request", started - 1],
    ["a clean-up at the same millisecond", started],
    ["a clean-up after the request started", started + 1],
    ["an unreadable time", "garbage"],
  ])("%s", async (_name, cleared) => {
    if (cleared !== undefined) await (await caches.open("content-cleared")).put("/cleared", new Response(String(cleared)));
    const request = new Request(new URL("/api/plan/private", window.location.origin).href);
    const state = { startedAt: started };
    const swKeeps = (await privatePlanGuard.cacheWillUpdate({ response: new Response("{}"), state })) !== null;
    await (await caches.open(PRIVATE_PLAN_CACHE)).put(request, new Response("{}"));
    await privatePlanGuard.cacheDidUpdate({ cacheName: PRIVATE_PLAN_CACHE, request, state });
    const swKeptAfterWrite = caches.urls(PRIVATE_PLAN_CACHE).length === 1;
    const pageRefuses = await clearedSince(started);
    // What the service worker ends up holding (its check, the write, its second check) is what the page refuses.
    expect(swKeeps && swKeptAfterWrite).toBe(!pageRefuses);
    // For a readable time each of its two checks agrees with the page on its own. (An unreadable one passes the first and
    // is removed by the second.)
    if (cleared !== "garbage") {
      expect(swKeeps).toBe(!pageRefuses);
      expect(swKeptAfterWrite).toBe(!pageRefuses);
    }
  });
});
