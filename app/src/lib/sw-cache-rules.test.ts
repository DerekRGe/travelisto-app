// @vitest-environment jsdom
/**
 * A4: the private plan's cache rule, driven the way Workbox's NetworkFirst drives a rule's plugins (requestWillFetch,
 * then the network, then cacheableResponse and cacheWillUpdate, the put, then cacheDidUpdate), against the very
 * objects vite.config.ts hands to the build. The clean-up is the app's own (clearPrivateOfflineData).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeCacheStorage, installFakeCaches } from "@/test/fake-caches";
import { clearPrivateOfflineData, PRIVATE_PLAN_CACHE } from "./offline";
import { contentGuard, privatePlanRule } from "./sw-cache-rules";

type Plugin = {
  requestWillFetch?: (p: { request: Request; state: Record<string, unknown> }) => Promise<Request>;
  cacheWillUpdate?: (p: { request: Request; response: Response; state: Record<string, unknown> }) => Promise<Response | null | undefined>;
  cacheDidUpdate?: (p: { cacheName: string; request: Request; newResponse: Response; state: Record<string, unknown> }) => Promise<void>;
};
type Rule = { options?: { cacheName?: string | null; cacheableResponse?: { statuses?: number[] }; plugins?: unknown[] } };

let caches: FakeCacheStorage;
beforeEach(() => {
  caches = installFakeCaches();
  localStorage.clear();
});

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const tick = (ms = 2) => new Promise((r) => setTimeout(r, ms));

/**
 * One request through a rule, as Workbox runs it. `network` answers when the test says; `beforePut` runs between
 * the cacheWillUpdate check and the cache write (the window a clean-up can fall into).
 */
async function throughRule(rule: Rule, url: string, network: Promise<Response>, beforePut?: () => Promise<void>) {
  const plugins = (rule.options?.plugins ?? []) as Plugin[];
  const states = plugins.map(() => ({}) as Record<string, unknown>);
  let request = new Request(new URL(url, window.location.origin).href);
  for (const [i, p] of plugins.entries()) if (p.requestWillFetch) request = await p.requestWillFetch({ request, state: states[i] });
  const response = await network;
  let toCache: Response | null | undefined = response.clone();
  const statuses = rule.options?.cacheableResponse?.statuses;
  if (statuses && !statuses.includes(toCache.status)) toCache = null;
  for (const [i, p] of plugins.entries()) if (toCache && p.cacheWillUpdate) toCache = await p.cacheWillUpdate({ request, response: toCache, state: states[i] });
  // Workbox's default when no plugin decides: only a 200.
  if (toCache && !plugins.some((p) => p.cacheWillUpdate) && toCache.status !== 200) toCache = null;
  if (!toCache) return response;
  await beforePut?.();
  const cacheName = rule.options?.cacheName as string;
  await (await caches.open(cacheName)).put(request, toCache);
  for (const [i, p] of plugins.entries()) await p.cacheDidUpdate?.({ cacheName, request, newResponse: toCache, state: states[i] });
  return response;
}

const PRIVATE = "/api/plan/private";
const held = async () => (await caches.has(PRIVATE_PLAN_CACHE) ? caches.urls(PRIVATE_PLAN_CACHE) : []);

describe("A4: a private-plan answer started before an account clean-up is never cached", () => {
  it("the answer lands after the clean-up: not written back", async () => {
    await (await caches.open(PRIVATE_PLAN_CACHE)).put(PRIVATE, json({ who: "first" }));
    const net = deferred<Response>();
    const pending = throughRule(privatePlanRule, PRIVATE, net.promise);
    await tick();
    await clearPrivateOfflineData();
    net.resolve(json({ who: "first, late" }));
    await pending;
    expect(await held()).toEqual([]);
  });

  it("the clean-up falls between the check and the cache write: the entry is taken out again", async () => {
    const net = deferred<Response>();
    net.resolve(json({ who: "first" }));
    await tick();
    await throughRule(privatePlanRule, PRIVATE, net.promise, () => clearPrivateOfflineData());
    expect(await held()).toEqual([]);
  });

  it("a request started after the clean-up is the next account's, and is kept", async () => {
    await clearPrivateOfflineData();
    await tick();
    await throughRule(privatePlanRule, PRIVATE, Promise.resolve(json({ who: "second" })));
    expect(await held()).toEqual([new URL(PRIVATE, window.location.origin).href]);
  });

  it("a refusal (403, family member) is never kept", async () => {
    await throughRule(privatePlanRule, PRIVATE, Promise.resolve(new Response("{}", { status: 403, headers: { "content-type": "application/json" } })));
    expect(await held()).toEqual([]);
  });
});

describe("the public plan's guard (the same clean-up time)", () => {
  const rule: Rule = { options: { cacheName: "content-traveler", plugins: [contentGuard] } };
  it("refuses an answer started before the clean-up and keeps one started after it", async () => {
    const net = deferred<Response>();
    const pending = throughRule(rule, "/content/content.json", net.promise);
    await tick();
    await clearPrivateOfflineData();
    net.resolve(json({ plan: 1 }));
    await pending;
    expect(caches.urls("content-traveler")).toEqual([]);
    await tick();
    await throughRule(rule, "/content/content.json", Promise.resolve(json({ plan: 2 })));
    expect(caches.urls("content-traveler")).toHaveLength(1);
  });

  it("refuses an answer whose request started in the same millisecond as the clean-up, as the private rule and the page do", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const net = deferred<Response>();
      const pending = throughRule(rule, "/content/content.json", net.promise);
      await clearPrivateOfflineData();
      net.resolve(json({ plan: 3 }));
      await pending;
      expect(caches.urls("content-traveler")).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });
});

/**
 * Q.10 (R2): every guarded rule gets the same two-sided protection. The plan's two caches (content-traveler,
 * content-family) and the private plan, each with the account clean-up falling before the request's answer, between the
 * check and the write, while the write is held, or not at all. Deferred promises and the fake cache's own hook; no sleeps.
 */
describe("Q.10: no obsolete entry stays readable, whichever rule wrote it", () => {
  const cases: Array<{ name: string; rule: Rule; url: string; cacheName: string }> = [
    { name: "content-traveler", rule: { options: { cacheName: "content-traveler", plugins: [contentGuard] } }, url: "/content/content.json", cacheName: "content-traveler" },
    { name: "content-family", rule: { options: { cacheName: "content-family", plugins: [contentGuard] } }, url: "/content/family.json", cacheName: "content-family" },
    { name: "private-plan", rule: privatePlanRule, url: PRIVATE, cacheName: PRIVATE_PLAN_CACHE },
  ];
  const readable = async (cacheName: string, url: string) => Boolean(await (await caches.open(cacheName)).match(url));

  for (const c of cases) {
    describe(c.name, () => {
      it("a clean-up before the answer lands: nothing is written", async () => {
        const net = deferred<Response>();
        const pending = throughRule(c.rule, c.url, net.promise);
        await clearPrivateOfflineData();
        net.resolve(json({ n: 1 }));
        await pending;
        expect(await readable(c.cacheName, c.url)).toBe(false);
      });

      it("a clean-up between the check and the write: the entry is taken out once written", async () => {
        await throughRule(c.rule, c.url, Promise.resolve(json({ n: 2 })), () => clearPrivateOfflineData());
        expect(await readable(c.cacheName, c.url)).toBe(false);
      });

      it("a clean-up while the write is held: nothing is readable when the write finishes", async () => {
        const hold = deferred<void>();
        const reached = deferred<void>();
        caches.onPut = async (u) => {
          if (!u.endsWith(c.url)) return; // the clean-up's own marker is written meanwhile
          reached.resolve();
          await hold.promise;
        };
        const pending = throughRule(c.rule, c.url, Promise.resolve(json({ n: 3 })));
        await reached.promise;
        await clearPrivateOfflineData();
        hold.resolve();
        await pending;
        expect(await readable(c.cacheName, c.url)).toBe(false);
      });

      it("no clean-up at all: the entry is kept, even when the write was held", async () => {
        const hold = deferred<void>();
        const reached = deferred<void>();
        caches.onPut = async (u) => {
          if (!u.endsWith(c.url)) return; // the clean-up's own marker is written meanwhile
          reached.resolve();
          await hold.promise;
        };
        const pending = throughRule(c.rule, c.url, Promise.resolve(json({ n: 4 })));
        await reached.promise;
        hold.resolve();
        await pending;
        expect(await readable(c.cacheName, c.url)).toBe(true);
      });
    });
  }

  it("the content guard's after-write step stands alone, as the service worker serializes it", () => {
    // Evaluated with no module scope: any reference to something outside the function would throw here.
    const rebuilt = new Function(`return (${contentGuard.cacheDidUpdate.toString()})`)();
    expect(typeof rebuilt).toBe("function");
  });
});
