/*
 * Runs in the service worker (loaded with importScripts, see vite.config.ts): the app's share target. Another app
 * (Instagram, TikTok, Photos) POSTs a link, some text or pictures to /share. The page can't read a POST body, so this
 * keeps the pictures in a small cache and answers with a redirect to the /share page, which reads them once and
 * deletes them. Nothing here leaves the phone.
 */
var SHARE_CACHE = "share-target";
var MAX_FILES = 10;

async function receiveShare(request) {
  var out = new URL("/share", self.location.origin);
  try {
    var form = await request.formData();
    ["title", "text", "url"].forEach(function (k) {
      var v = form.get(k);
      if (typeof v === "string" && v) out.searchParams.set(k, v.slice(0, 2000));
    });
    var files = form
      .getAll("media")
      .filter(function (f) {
        return f && typeof f !== "string" && typeof f.type === "string" && f.type.indexOf("image/") === 0;
      })
      .slice(0, MAX_FILES);
    var cache = await caches.open(SHARE_CACHE);
    var old = await cache.keys();
    await Promise.all(old.map(function (k) { return cache.delete(k); }));
    for (var i = 0; i < files.length; i++) {
      await cache.put("/share-files/" + i, new Response(files[i], { headers: { "content-type": files[i].type, "x-file-name": encodeURIComponent(files[i].name || "photo") } }));
    }
    if (files.length) out.searchParams.set("files", String(files.length));
  } catch (e) {
    swLog("sw.share_failed", e, "warn");
    out.searchParams.set("error", "1");
  }
  return Response.redirect(out.toString(), 303);
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "POST") return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname !== "/share") return;
  event.respondWith(receiveShare(req));
});
