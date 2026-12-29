/*
 * Runs in the service worker on activate (loaded with importScripts, see vite.config.ts). Before 2026-11 the plan
 * lived in one shared "content" cache; each role now has its own. Moving the entries instead of dropping them means a
 * phone that upgrades on a poor connection still has its plan offline.
 *
 * A family member's content.json came back from the worker with `Vary: Cookie`, so each entry says whose it is.
 * Its pages.json (empty) isn't needed. The old cache goes only once everything in it has been moved. Safe to run again.
 */
async function migrateContentCache() {
  if (!(await caches.has("content"))) return;
  const old = await caches.open("content");
  let moved = true;
  for (const request of await old.keys()) {
    try {
      const response = await old.match(request, { ignoreVary: true });
      if (!response) continue;
      const url = new URL(request.url);
      const substituted = /\bcookie\b/i.test(response.headers.get("vary") || "");
      if (substituted && !url.pathname.endsWith("/content.json")) continue;
      const target = await caches.open(substituted || url.pathname.endsWith("/family.json") ? "content-family" : "content-traveler");
      const key = substituted ? url.origin + url.pathname.replace(/content\.json$/, "family.json") : request.url;
      if (await target.match(key, { ignoreVary: true })) continue;
      const headers = new Headers(response.headers);
      headers.delete("vary");
      await target.put(key, new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
    } catch {
      moved = false;
    }
  }
  if (moved) await caches.delete("content");
}

self.addEventListener("activate", (event) => event.waitUntil(migrateContentCache().catch((e) => swLog("sw.content_migrate_failed", e, "warn"))));

// The app asks again at start-up if the old cache is still there (the browser can kill activate part way through).
self.addEventListener("message", (event) => {
  if (event.data !== "migrate-content") return;
  event.waitUntil(migrateContentCache().catch((e) => swLog("sw.content_migrate_failed", e, "warn")).then(() => event.ports[0]?.postMessage("done")));
});
