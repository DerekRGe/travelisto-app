/*
 * Runs in the service worker (loaded first with importScripts, see vite.config.ts). The service worker's half of the
 * logging contract (docs/logging.md): its scripts can't import src/lib/log.ts, so they report errors through
 * swLog(event, error) in the same shape, straight to POST /api/logs (the Access cookie rides along). Events must be
 * registered in src/shared/log-events.ts with service "sw"; the worker drops anything else. Only the error's class
 * is sent, never its message, a URL or what was shared. At most 10 lines per service-worker start; a failing send
 * is dropped silently.
 */
var SW_LOG_MAX = 10;
var swLogSent = 0;
var swLogSession = Math.random().toString(36).slice(2, 12).replace(/[^a-z0-9]/g, "a").padEnd(6, "0");

function swLog(event, error, level) {
  try {
    if (swLogSent >= SW_LOG_MAX) return;
    swLogSent++;
    var name = error && typeof error.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(error.name) ? error.name : "Error";
    var line = {
      event: event,
      level: level || "error",
      outcome: "failed",
      fields: { online: self.navigator ? self.navigator.onLine !== false : true },
      error: { class: name, msg: "other" },
      session: swLogSession,
    };
    fetch("/api/logs", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lines: [line] }),
    }).catch(function () {});
  } catch (e) {
    /* logging never breaks the service worker */
  }
}
