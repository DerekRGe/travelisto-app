/**
 * Service worker cache rules that guard a person's plan (vite.config.ts puts them in `runtimeCaching`). They live here,
 * not in vite.config.ts, so unit tests can drive the very objects the build serializes (sw-cache-rules.test.ts).
 *
 * Workbox serializes every function below into the service worker by its source text: nothing in a function may use
 * anything from outside it (no imports, no constants from this file). The cache names are written out for that reason;
 * src/lib/offline.ts names the same caches.
 */
import type { VitePWAOptions } from "vite-plugin-pwa";

type RuntimeCaching = NonNullable<NonNullable<VitePWAOptions["workbox"]>["runtimeCaching"]>[number];

// The service worker has `self` and `caches`; Node's types don't.
declare const self: { location: { origin: string } };
declare const caches: {
  open(name: string): Promise<{ match(req: Request | string, opts?: { ignoreVary?: boolean }): Promise<Response | undefined>; delete(req: Request | string): Promise<boolean> }>;
  has(name: string): Promise<boolean>;
};

/**
 * The after-write step both guards share (one definition, so the two cannot drift): once an entry is written, it is
 * checked again, and taken out if an account clean-up has happened since its request started. The check before the
 * write and the write are two steps, and a clean-up can fall between them or while the write is held (it writes its
 * time first, then deletes the cache: src/lib/offline.ts clearPrivateOfflineData). Self-contained: Workbox serializes it.
 */
const dropIfCleared = async ({ cacheName, request, state }: { cacheName: string; request: Request; state?: Record<string, unknown> }) => {
  const cleared = await (await caches.open("content-cleared")).match("/cleared");
  if (Number(cleared ? await cleared.text() : 0) < Number(state?.startedAt ?? 0)) return;
  if (await caches.has(cacheName)) await (await caches.open(cacheName)).delete(request);
};

/**
 * What may enter a plan cache: a real JSON 200, never a family member's substituted content.json (the worker marks it
 * `Vary: Cookie`, worker/assets.ts), and nothing whose request started before the app last cleared the plan
 * (src/lib/offline.ts), so a slow answer can't put a signed-out account's plan back.
 */
export const contentGuard = {
  requestWillFetch: async ({ request, state }: { request: Request; state?: Record<string, unknown> }) => {
    if (state) state.startedAt = Date.now();
    return request;
  },
  cacheWillUpdate: async ({ response, state }: { response: Response; state?: Record<string, unknown> }) => {
    if (response.status !== 200 || !(response.headers.get("content-type") ?? "").includes("json")) return null;
    if (/\bcookie\b/i.test(response.headers.get("vary") ?? "")) return null;
    const cleared = await (await caches.open("content-cleared")).match("/cleared");
    return Number(cleared ? await cleared.text() : 0) >= Number(state?.startedAt ?? 0) ? null : response;
  },
  /** The entry is checked again once written (dropIfCleared), as the private plan's is. */
  cacheDidUpdate: dropIfCleared,
};

/**
 * The same clean-up time guards the travelers' part of the plan (A4): an answer whose request started at or before the
 * app's last account clean-up is not kept. The check and the write are two steps, and a clean-up can fall between them
 * (it writes its time first, then deletes the cache: src/lib/offline.ts clearPrivateOfflineData). So once written, the
 * entry is checked again (dropIfCleared), and taken out if a clean-up has happened since its request started.
 */
export const privatePlanGuard = {
  requestWillFetch: async ({ request, state }: { request: Request; state?: Record<string, unknown> }) => {
    if (state) state.startedAt = Date.now();
    return request;
  },
  cacheWillUpdate: async ({ response, state }: { response: Response; state?: Record<string, unknown> }) => {
    if (response.status !== 200) return null;
    const cleared = await (await caches.open("content-cleared")).match("/cleared");
    return Number(cleared ? await cleared.text() : 0) >= Number(state?.startedAt ?? 0) ? null : response;
  },
  cacheDidUpdate: dropIfCleared,
};

/**
 * The travelers' part of the plan: fresh when online, last copy when offline. Only a 200 is kept (family members get
 * 403), in its own cache that the app clears on sign-out, on an account change and when a family member signs in
 * (src/lib/offline.ts), and never an answer that was on its way during that clean-up (privatePlanGuard). Two entries:
 * English and the language being read (/api/plan/private?lang=es-MX), which "Save for offline" keeps both of.
 */
export const privatePlanRule: RuntimeCaching = {
  urlPattern: ({ url }) => url.pathname === "/api/plan/private",
  handler: "NetworkFirst",
  method: "GET",
  options: { cacheName: "private-plan", networkTimeoutSeconds: 4, expiration: { maxEntries: 2 }, cacheableResponse: { statuses: [200] }, plugins: [privatePlanGuard] },
};

/**
 * Every runtime cache rule of the service worker, in the order Workbox tries them (the first match answers). vite.config.ts hands this list
 * to the build, and src/lib/offline.test.ts reads the same list to know which cache a request lands in, so the two cannot drift.
 * The functions are serialized by source text (see the top of this file): nothing in one may use anything outside it.
 */
export const runtimeCaching: RuntimeCaching[] = [
    // The page: from the network (so it is this trip's, with a nonce that matches its CSP header), the last good copy
    // when the network fails or takes over 3 s. The cache stores the whole response, headers included, because the
    // copy's nonce only works with the header it came with. Every address in the app is the same shell, so they share
    // one entry, keyed "/". /api/ answers itself; /cdn-cgi/ is Cloudflare Access (sign-out, sign-in) and must reach the network.
    {
      urlPattern: ({ request, url }) => request.mode === "navigate" && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/cdn-cgi/"),
      handler: "NetworkFirst",
      options: {
        cacheName: "pages",
        networkTimeoutSeconds: 3,
        plugins: [
          {
            cacheKeyWillBeUsed: async () => new URL("/", self.location.origin).href,
            cacheWillUpdate: async ({ response }: { response: Response }) => (response.status === 200 && (response.headers.get("content-type") ?? "").includes("text/html") ? response : null),
          },
        ],
      },
    },
    // Private tickets: always from the network, so viewing one online stores
    // nothing. Only when the network fails is the copy read back that the
    // traveler chose to keep ("Save for offline", src/lib/offline.ts). The
    // app evicts that cache on sign-out/account changes and after deletion.
    {
      urlPattern: ({ url }) => url.pathname.startsWith("/api/attachments/"),
      handler: "NetworkOnly",
      method: "GET",
      options: {
        plugins: [
          {
            handlerDidError: async ({ request }) => (await (await caches.open("private-tickets-v2")).match(request, { ignoreVary: true })) ?? undefined,
          },
        ],
      },
    },
    // The travelers' part of the plan (src/lib/sw-cache-rules.ts).
    privatePlanRule,
    // Plan photos (R2 via the worker): a URL holds the photo's hash and never changes, so keep them for good.
    {
      urlPattern: ({ url }) => url.pathname.startsWith("/api/img/"),
      handler: "CacheFirst",
      method: "GET",
      options: { cacheName: "photos", expiration: { maxEntries: 600 }, cacheableResponse: { statuses: [200] } },
    },
    // The weather forecast (public, refreshed every 6 h): fresh when online, last copy when offline.
    {
      urlPattern: ({ url }) => url.pathname === "/api/weather",
      handler: "NetworkFirst",
      method: "GET",
      options: { cacheName: "weather", networkTimeoutSeconds: 4, expiration: { maxEntries: 1 }, cacheableResponse: { statuses: [200] } },
    },
    // The rest of the people API must always hit the network (never cached).
    { urlPattern: ({ url }) => url.pathname.startsWith("/api/"), handler: "NetworkOnly" },
    // Plan content: fresh when online, last copy when offline. One cache per role, and no cached
    // copy at all until the role is known (the client sends x-content-role then).
    {
      urlPattern: ({ url, request }) => url.pathname.startsWith("/content/") && url.pathname.endsWith(".json") && request.headers.has("x-content-role"),
      handler: "NetworkOnly",
    },
    {
      urlPattern: ({ url }) => url.pathname.startsWith("/content/") && url.pathname.endsWith("/family.json"),
      handler: "NetworkFirst",
      options: { cacheName: "content-family", networkTimeoutSeconds: 4, expiration: { maxEntries: 4 }, plugins: [contentGuard] },
    },
    {
      urlPattern: ({ url }) => url.pathname.startsWith("/content/") && url.pathname.endsWith(".json"),
      handler: "NetworkFirst",
      options: { cacheName: "content-traveler", networkTimeoutSeconds: 4, expiration: { maxEntries: 10 }, plugins: [contentGuard] },
    },
    // Self-hosted fonts (only when a trip uses a local script).
    {
      urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith(".woff2"),
      handler: "CacheFirst",
      options: { cacheName: "fonts", expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 365 } },
    },
    // OpenFreeMap styles / tiles / glyphs / sprites for offline maps.
    {
      urlPattern: ({ url }) => url.hostname === "tiles.openfreemap.org" && url.pathname.startsWith("/styles/"),
      handler: "StaleWhileRevalidate",
      options: { cacheName: "map-styles", expiration: { maxEntries: 10 } },
    },
    {
      urlPattern: ({ url }) => url.hostname === "tiles.openfreemap.org",
      handler: "CacheFirst",
      options: {
        cacheName: "map-tiles",
        expiration: { maxEntries: 4000, maxAgeSeconds: 60 * 60 * 24 * 60 },
        cacheableResponse: { statuses: [0, 200] },
      },
    },
];
