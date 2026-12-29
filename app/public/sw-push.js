/*
 * Runs in the service worker (loaded with importScripts, see vite.config.ts): shows the notifications the worker
 * sends (worker/notify.ts) and opens the right page when one is tapped. The text arrives already in the person's
 * language. A tap only ever opens a page of this app.
 */
function samePath(url) {
  try {
    var u = new URL(url || "/", self.location.origin);
    return u.origin === self.location.origin ? u.pathname + u.search + u.hash : "/";
  } catch (e) {
    return "/";
  }
}

async function showPush(data) {
  var title = typeof data.title === "string" && data.title ? data.title : "Trip Planner";
  await self.registration.showNotification(title, {
    body: typeof data.body === "string" ? data.body : "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    data: { url: samePath(data.url) },
  });
  if (self.navigator && "setAppBadge" in self.navigator) {
    var shown = await self.registration.getNotifications();
    await self.navigator.setAppBadge(shown.length).catch(function () {});
  }
}

self.addEventListener("push", function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = {};
  }
  // Every push must show something (browsers penalise silent ones), even if the message couldn't be read.
  event.waitUntil(
    showPush(data || {}).catch(function (e) {
      swLog("sw.push_failed", e);
    }),
  );
});

async function openFromNotification(url) {
  // A notification about Home says so: a plain "/" start would reopen the page the app was last on (src/lib/resume.ts).
  var target = new URL(url === "/" ? "/?from=notification" : url, self.location.origin).href;
  var windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (var i = 0; i < windows.length; i++) {
    var client = windows[i];
    if (new URL(client.url).origin !== self.location.origin) continue;
    await client.focus();
    if (client.url !== target && "navigate" in client) await client.navigate(target).catch(function () {});
    return;
  }
  await self.clients.openWindow(target);
}

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = samePath(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async function () {
      if (self.navigator && "setAppBadge" in self.navigator) {
        var left = await self.registration.getNotifications();
        await (left.length ? self.navigator.setAppBadge(left.length) : self.navigator.clearAppBadge()).catch(function () {});
      }
      await openFromNotification(url);
    })().catch(function (e) {
      swLog("sw.notification_click_failed", e);
    }),
  );
});
