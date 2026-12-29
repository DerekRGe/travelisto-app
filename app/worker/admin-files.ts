/**
 * The operator's routes on one trip's FILES (roadmap 3.12), under /api/admin/trips/:tripId/, behind the same gate as the
 * database routes (worker/admin-trip-db.ts: the admin token or a signed-in platform admin; the trip is named by id, never by
 * the request's hostname). They exist so the importer (scripts/import/files.ts) can put an older trip's tickets and journal
 * photos under the keys its imported rows already name, with no direct bucket command:
 *
 *   PUT  /files/<key>      store the body under trips/<id>/<key>. Create-only (409 when the key exists) unless ?replace=1.
 *   HEAD|GET /files/<key>  does it exist; its size and type ({size, contentType}, and as x-file-size / x-file-type), never the bytes
 *   GET  /files?prefix=    one page of keys and sizes under the trip's prefix: {objects:[{key,size}], truncated, cursor?}
 *   GET  /settings         the trip's settings (the importer's checks run under them; the triage and member routes cannot name another trip)
 *
 * Which keys, which types and how big: src/shared/file-keys.ts. There is no delete route and no way to name `plan/` (the
 * published versions), `backups/` or anything outside the trip's prefix. The body is never logged, and neither is the key
 * (an uploaded file's name is part of it): the log line carries the kind of file and its size.
 */
import { parseTripSettings } from "../src/shared/trip-settings";
import { ruleForKey } from "../src/shared/file-keys";
import { knownTrip } from "./admin-trip-db";
import type { App, Ctx } from "./env";
import { filesOfTrip, hasFiles } from "./files";
import { BodyTooLarge, readAtMost } from "./http";
import { log } from "./log";

const noStore = { "cache-control": "no-store" };
const LIST_PREFIX = /^[\w.\-/ ()]{0,400}$/;
const PAGE_MAX = 1000;

/** The key in the path after `/files/`, each segment decoded; null when it cannot be decoded or a segment hides a slash. */
function keyOf(c: Ctx): string | null {
  const path = new URL(c.req.url).pathname;
  const at = path.indexOf("/files/");
  if (at < 0) return null;
  try {
    const parts = path
      .slice(at + "/files/".length)
      .split("/")
      .map(decodeURIComponent);
    return parts.some((p) => p.includes("/") || p.includes("\\")) ? null : parts.join("/");
  } catch {
    return null;
  }
}

const refuse = (c: Ctx, status: 400 | 404 | 409 | 413 | 415 | 503, error: string) => c.json({ error }, status, noStore);

export function registerAdminFilesRoutes(app: App) {
  app.put("/admin/trips/:tripId/files/*", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!hasFiles(c.env)) return refuse(c, 503, "File storage isn't set up");
    const key = keyOf(c);
    const rule = key === null ? null : ruleForKey(key);
    if (key === null || !rule) return refuse(c, 400, "That is not a key a trip's files can hold");
    if (!rule.ok) return refuse(c, 400, `That key is not allowed: ${rule.reason}`);
    const type = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!rule.rule.types.includes(type)) return refuse(c, 415, `A file at that key is one of: ${rule.rule.types.join(", ")}`);
    const declared = c.req.header("content-length");
    if (declared !== undefined && Number(declared) > rule.rule.maxBytes) return refuse(c, 413, `A file at that key can be up to ${rule.rule.maxBytes} bytes`);
    const replace = c.req.query("replace") === "1";
    const files = filesOfTrip(c.env, t.id);
    const existing = await files.head(key);
    if (existing && !replace) return refuse(c, 409, "That key already holds a file (add ?replace=1 to overwrite it)");
    let bytes: Uint8Array;
    try {
      bytes = await readAtMost(c.req.raw.body, rule.rule.maxBytes);
    } catch (e) {
      if (e instanceof BodyTooLarge) return refuse(c, 413, `A file at that key can be up to ${rule.rule.maxBytes} bytes`);
      throw e;
    }
    if (!bytes.byteLength) return refuse(c, 400, "The file is empty");
    // Create-only is held by the bucket too, so two importers racing cannot both win.
    const stored = await files.put(key, bytes, { httpMetadata: { contentType: type }, ...(replace ? {} : { onlyIf: { etagDoesNotMatch: "*" } }) });
    if (!stored) return refuse(c, 409, "That key already holds a file (add ?replace=1 to overwrite it)");
    log.info("admin.file_put", { trip: t.id, category: rule.rule.category, bytes: bytes.byteLength, replaced: Boolean(existing) }, { outcome: "ok" });
    return c.json({ stored: true, size: bytes.byteLength, replaced: Boolean(existing) }, existing ? 200 : 201, noStore);
  });

  app.get("/admin/trips/:tripId/files", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    if (!hasFiles(c.env)) return refuse(c, 503, "File storage isn't set up");
    const prefix = c.req.query("prefix") ?? "";
    const cursor = c.req.query("cursor") || undefined;
    if (!LIST_PREFIX.test(prefix) || prefix.split("/").some((p) => p === "." || p === "..") || (cursor !== undefined && cursor.length > 2000)) return refuse(c, 400, "prefix is a key prefix without .. segments; cursor is the one a page returned");
    const page = await filesOfTrip(c.env, t.id).list({ prefix, cursor });
    log.info("admin.db_call", { trip: t.id, action: "files_list", count: page.objects.length }, { outcome: "ok" });
    return c.json({ objects: page.objects.slice(0, PAGE_MAX), truncated: page.truncated, ...(page.cursor ? { cursor: page.cursor } : {}) }, 200, noStore);
  });

  // Metadata only, never the bytes. Hono answers HEAD from the GET handler and drops the body, so one handler serves both.
  app.get("/admin/trips/:tripId/files/*", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const key = keyOf(c);
    if (key === null || !hasFiles(c.env)) return refuse(c, 404, "Not found");
    const found = await filesOfTrip(c.env, t.id).head(key);
    if (!found) return refuse(c, 404, "Not found");
    const contentType = found.httpMetadata?.contentType ?? "application/octet-stream";
    return c.json({ size: found.size, contentType }, 200, { ...noStore, "x-file-size": String(found.size), "x-file-type": contentType });
  });

  app.get("/admin/trips/:tripId/settings", async (c) => {
    const t = await knownTrip(c);
    if (t instanceof Response) return t;
    const row = await c.env.DB.prepare("SELECT settings FROM trips WHERE id=?").bind(t.id).first<{ settings: string }>();
    if (!row) return refuse(c, 404, "Not found");
    try {
      const settings = parseTripSettings(JSON.parse(row.settings));
      log.info("admin.db_call", { trip: t.id, action: "settings" }, { outcome: "ok" });
      return c.json(settings, 200, noStore);
    } catch {
      return c.json({ error: "The trip's stored settings do not pass the schema" }, 500, noStore);
    }
  });
}
