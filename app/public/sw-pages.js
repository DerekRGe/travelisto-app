/* Imported by the generated service worker (vite.config.ts importScripts).
 *
 * The page is not precached (it is different for every trip and carries a per-response nonce, worker/theme-delivery.ts):
 * navigations go to the network first and the last good copy is kept in the "pages" cache, under one key, "/".
 * That copy is only kept when a page is visited with the service worker already in charge, so a first visit would
 * leave nothing to start from offline. This fetches the page once when the worker installs, which is when the network
 * is known to be there. The copy keeps the headers it came with, so its nonce still matches its own CSP.
 * It is replaced by every later online page load. Failure is fine: the next online load fills it. */
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open("pages")
      .then((cache) => cache.add(new Request("/", { credentials: "same-origin" })))
      .catch(() => {}),
  );
});
