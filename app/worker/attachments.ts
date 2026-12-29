/** Tickets and booking files (R2), and plan photos. */
import { type Attachment, ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES } from "../src/shared/api";
import { DETAILS_TO_COME } from "../src/shared/booking-placeholder";
import { isAdmin } from "./auth";
import { bookingBody, insertBooking } from "./bookings";
import { requireKnownTarget } from "./catalog";
import { all, attachmentOut, markDirty, newId, now, type Row } from "./db";
import type { PersonId } from "./people";
import type { App, Env } from "./env";
import { BodyTooLarge, err, readAtMost, readBody, targetId } from "./http";
import { commit, entityId, operation } from "./idempotency";
import { withinRateLimit } from "./ratelimit";
import { log } from "./log";
import { fencedTripWrite } from "./trip-life";
import { tripData } from "./trip-context";
import { type FileStore, hasFiles, sharedFiles, tripFiles } from "./files";

// ---------- tickets and booking files (R2) ----------
export const ATTACHMENT_COLS = "SELECT id,target_id,email_id,user_id,filename,content_type,size,created_at FROM attachments";
const safeName = (n: string) => n.replace(/[^\w.\- ()]+/g, "_").slice(-120) || "file";

export async function queueR2Delete(db: D1Database, key: string, attachmentId: string, error?: unknown, notBefore?: string) {
  await db
    .prepare(
      `INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at,last_error,not_before) VALUES (?,?,?,?,?)
       ON CONFLICT(r2_key) DO UPDATE SET last_error=excluded.last_error`,
    )
    .bind(key, attachmentId, now(), error ? String(error).slice(0, 500) : null, notBefore ?? null)
    .run();
}

/** Delete now if R2 will; otherwise the queued row (which the caller already wrote) is left for the cron. */
export async function deleteQueuedObject(env: Env, key: string) {
  if (!hasFiles(env)) return;
  try {
    await tripFiles(env).delete(key);
    await tripData().prepare("DELETE FROM pending_r2_deletions WHERE r2_key=?").bind(key).run();
  } catch (e) {
    log.warn("r2.delete_failed", { count: 1, queued: true }, { err: e });
    await tripData()
      .prepare("UPDATE pending_r2_deletions SET last_error=? WHERE r2_key=?")
      .bind(String(e).slice(0, 500), key)
      .run()
      .catch(() => {});
  }
}

/** Retry privacy-safe R2 cleanup after D1 metadata has already been removed. */
export async function drainPendingDeletes(env: Env): Promise<number> {
  if (!hasFiles(env)) return 0;
  let rows: { r2_key: string; attachment_id: string }[];
  try {
    rows = await all(tripData(), "SELECT r2_key,attachment_id FROM pending_r2_deletions WHERE not_before IS NULL OR not_before<=? ORDER BY created_at LIMIT 20", now());
  } catch (e) {
    log.warn("db.read_degraded", { part: "r2_queue" }, { err: e });
    return 0;
  }
  let failed = 0;
  let first: unknown;
  for (const row of rows) {
    try {
      await tripFiles(env).delete(row.r2_key);
      await tripData().prepare("DELETE FROM pending_r2_deletions WHERE r2_key=?").bind(row.r2_key).run();
    } catch (e) {
      if (!failed++) first = e;
      await tripData()
        .prepare("UPDATE pending_r2_deletions SET last_error=? WHERE r2_key=?")
        .bind(String(e).slice(0, 500), row.r2_key)
        .run();
    }
  }
  // One summary line for the pass (docs/logging.md → What not to log).
  if (failed) log.warn("r2.delete_failed", { count: failed, queued: true }, { err: first });
  return rows.length - failed;
}

/**
 * Store one file with a stable id, so a redelivered email can't add it twice. Each attempt uses its own object and
 * writes its deletion down first: if it dies anywhere, the cron removes that object. Only the attempt whose row
 * landed takes its deletion back, in the same batch as the row.
 */
export async function putAttachmentOnce(env: Env, f: { id: string; body: ArrayBuffer; size: number; filename: string; contentType: string; user: PersonId; emailId: string; notBefore: string }) {
  const existing = await tripData().prepare("SELECT 1 FROM attachments WHERE id=?").bind(f.id).first();
  if (existing) return;
  const key = `emails/${f.emailId}/${f.id}-${newId("v")}-${safeName(f.filename)}`;
  await queueR2Delete(tripData(), key, f.id, undefined, f.notBefore);
  await tripFiles(env).put(key, f.body, { httpMetadata: { contentType: f.contentType } });
  await tripData().batch([
    tripData().prepare("INSERT OR IGNORE INTO attachments (id,target_id,email_id,user_id,filename,content_type,size,r2_key,created_at) VALUES (?,NULL,?,?,?,?,?,?,?)").bind(f.id, f.emailId, f.user, f.filename.slice(0, 200), f.contentType, f.size, key, now()),
    tripData().prepare("DELETE FROM pending_r2_deletions WHERE r2_key=? AND EXISTS (SELECT 1 FROM attachments WHERE id=? AND r2_key=?)").bind(key, f.id, key),
  ]);
}

/** How long a staged object is left alone before the timer may delete it: far longer than one upload request can run. */
export const STAGED_MS = 60 * 60_000;

/**
 * Store an object ahead of the row that names it, staged (the rule of `putAttachmentOnce`, for every upload; docs/development/architecture.md §6,
 * "Operations"). The trip database and the bucket share no transaction, so: the object's deletion is queued first, not before STAGED_MS
 * from now; then the bytes go under `key`, which no other attempt uses; the batch that writes the row must include `keep`, which takes
 * the deletion back, so the object stays only if its row was stored. A request that stops anywhere in between leaves the queued
 * deletion, which the five-minute timer carries out once that time has passed. `discard` deletes the object at once after a batch
 * that did not store it.
 */
export async function stageObject(db: D1Database, files: FileStore, key: string, ownerId: string, body: ArrayBuffer, contentType: string): Promise<{ keep: D1PreparedStatement; discard: () => Promise<void> }> {
  await queueR2Delete(db, key, ownerId, undefined, new Date(Date.now() + STAGED_MS).toISOString());
  await files.put(key, body, { httpMetadata: { contentType } });
  return {
    keep: db.prepare("DELETE FROM pending_r2_deletions WHERE r2_key=?").bind(key),
    discard: async () => {
      try {
        // Still queued: its row was not stored (the batch that stores it takes the deletion back), so the object is this attempt's alone.
        if (!(await db.prepare("SELECT 1 AS x FROM pending_r2_deletions WHERE r2_key=?").bind(key).first())) return;
        await files.delete(key);
        await db.prepare("DELETE FROM pending_r2_deletions WHERE r2_key=?").bind(key).run();
      } catch (e) {
        // The queued deletion stays: the timer removes the object once its time has passed.
        log.warn("r2.delete_failed", { count: 1, queued: true }, { err: e });
      }
    },
  };
}

/**
 * An uploaded ticket or booking file, staged (`stageObject`), and the statements that store its row: the route commits them with its
 * receipt. `id` is the operation's (`entityId`), so a retry names the same row; the object's key is this attempt's own.
 */
async function stageUpload(env: Env, id: string, f: { body: ArrayBuffer; size: number; filename: string; contentType: string; user: PersonId; targetId: string }) {
  const key = `uploads/${f.targetId}/${id}-${newId("v")}-${safeName(f.filename)}`;
  const staged = await stageObject(tripData(), tripFiles(env), key, id, f.body, f.contentType);
  // The row as stored (the id of who added it); the answer carries the name too (attachmentOut).
  const row = { id, target_id: f.targetId, email_id: null, user_id: f.user, filename: f.filename.slice(0, 200), content_type: f.contentType, size: f.size, created_at: now() };
  const insert = tripData()
    .prepare("INSERT INTO attachments (id,target_id,email_id,user_id,filename,content_type,size,r2_key,created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .bind(row.id, row.target_id, row.email_id, row.user_id, row.filename, row.content_type, row.size, key, row.created_at);
  return { file: attachmentOut(row), statements: [insert, staged.keep], discard: staged.discard };
}

// ---------- photos (data/images.csv; R2 img/<file>-t.webp, -m.webp and -f.webp) ----------
// Plan photos, not private files: family members see them too. The name holds the photo's hash, so
// a given URL never changes and can be cached for good (the service worker keeps them offline).
/** A processed plan photo is at most 2 MB. */
const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const IMG_NAME = /^[a-f0-9]{12}-[tmf]\.webp$/;

/** Is this a WebP file (a RIFF container whose form is WEBP)? Photos are uploaded as WebP only. */
export function isWebp(body: ArrayBuffer): boolean {
  const b = new Uint8Array(body, 0, Math.min(12, body.byteLength));
  return String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP";
}

export function registerAttachmentRoutes(app: App) {
  // An upload is an operation: its target, name and booking details are in the query, so they are part of its fingerprint.
  app.post("/attachments", operation({ maxBytes: ATTACHMENT_MAX_BYTES, tooLarge: "Files can be up to 15 MB" }), async (c) => {
    if (!hasFiles(c.env)) return c.json({ error: "File storage isn't set up yet" }, 503);
    if (!(await withinRateLimit(c.env.DB, `${c.get("email")}:uploads`, 12))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many uploads; try again in a minute");
    }
    const parsedTarget = targetId.safeParse(c.req.query("target_id"));
    const filename = c.req.query("filename")?.trim();
    const type = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const lengthHeader = c.req.header("content-length");
    const declaredSize = lengthHeader === undefined ? undefined : Number(lengthHeader);
    if (!parsedTarget.success || !filename) return err(c, 400, "target_id and filename are required");
    if (filename.length > 200 || /[\u0000-\u001f\u007f]/.test(filename)) return err(c, 400, "Invalid filename");
    if (!(ATTACHMENT_TYPES as readonly string[]).includes(type)) return err(c, 400, "Only PDFs, images and wallet passes can be added");
    if (declaredSize !== undefined && (!Number.isSafeInteger(declaredSize) || declaredSize < 1)) return err(c, 400, "Invalid Content-Length");
    if (declaredSize !== undefined && declaredSize > ATTACHMENT_MAX_BYTES) return err(c, 413, "Files can be up to 15 MB");
    const unknown = await requireKnownTarget(c, parsedTarget.data, "items");
    if (unknown) return unknown;
    let bytes: Uint8Array;
    try {
      bytes = await readBody(c.req.raw, ATTACHMENT_MAX_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return err(c, 413, "Files can be up to 15 MB");
      throw e;
    }
    if (!bytes.byteLength) return err(c, 400, "The file is empty");
    if (declaredSize !== undefined && declaredSize !== bytes.byteLength) return err(c, 400, "Content-Length does not match the file");
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    // The body may have taken minutes: the trip is asked again, fresh, before the write and after it (Q.17, worker/trip-life.ts).
    return fencedTripWrite(c, async () => {
      // A ticket with no confirmation number yet still makes the booking ("Details to come"), so the file isn't lost.
      // Retrying with the same client_key returns the first booking and its file instead of adding another.
      if (c.req.query("new_booking") === "1") {
        const checked = bookingBody.safeParse({
          target_id: parsedTarget.data,
          provider: DETAILS_TO_COME,
          travelers: c.req.query("travelers") || undefined,
          client_key: c.req.query("client_key") || undefined,
        });
        if (!checked.success) return err(c, 400, checked.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; "));
        const made = await insertBooking(c, checked.data, c.get("userId"));
        if (made instanceof Response) return made;
        if (made.fresh) await markDirty(tripData());
        else {
          const again = await all<Attachment>(tripData(), `${ATTACHMENT_COLS} WHERE target_id=? AND user_id=? AND filename=? AND size=? ORDER BY created_at ASC LIMIT 1`, parsedTarget.data, c.get("userId"), filename.slice(0, 200), bytes.byteLength);
          if (again[0]) return c.json({ ...attachmentOut(again[0] as unknown as Row), booking: made.b }, 200);
        }
        // The booking is made first (a retry finds it by client_key); the file, its row and the receipt are stored together.
        const staged = await stageUpload(c.env, entityId(c, "at"), { body, size: bytes.byteLength, filename, contentType: type, user: c.get("userId"), targetId: parsedTarget.data });
        return (await commit(c, staged.statements, { status: 201, body: { ...staged.file, booking: made.b } }, { discard: staged.discard })).response;
      }
      const staged = await stageUpload(c.env, entityId(c, "at"), { body, size: bytes.byteLength, filename, contentType: type, user: c.get("userId"), targetId: parsedTarget.data });
      return (await commit(c, staged.statements, { status: 201, body: staged.file }, { discard: staged.discard })).response;
    });
  });

  app.get("/attachments/:id", async (c) => {
    const row = await tripData().prepare("SELECT * FROM attachments WHERE id=?").bind(c.req.param("id")).first<Attachment & { r2_key: string }>();
    if (!row || !hasFiles(c.env)) return err(c, 404, "Not found");
    const obj = await tripFiles(c.env).get(row.r2_key);
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: {
        "content-type": row.content_type,
        "content-length": String(obj.size),
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        // The app may offer an explicit offline copy, but the authenticated HTTP response itself must
        // revalidate so deletion/account changes are not defeated by the browser cache.
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
      },
    });
  });

  app.delete("/attachments/:id", async (c) => {
    const row = await tripData().prepare("SELECT user_id, r2_key FROM attachments WHERE id=?").bind(c.req.param("id")).first<{ user_id: string; r2_key: string }>();
    if (!row) return err(c, 404, "Not found");
    if (row.user_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the person who added it or the trip administrator can remove it");
    const id = c.req.param("id");
    // Queue and metadata deletion are one D1 transaction: access is revoked immediately, while an R2
    // outage leaves a durable cleanup task instead of restoring a broken/partly-deleted attachment.
    await tripData().batch([
      tripData()
        .prepare(
          `INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at,last_error) VALUES (?,?,?,NULL)
           ON CONFLICT(r2_key) DO NOTHING`,
        )
        .bind(row.r2_key, id, now()),
      tripData().prepare("DELETE FROM attachments WHERE id=?").bind(id),
    ]);
    if (hasFiles(c.env)) {
      try {
        await tripFiles(c.env).delete(row.r2_key);
        await tripData().prepare("DELETE FROM pending_r2_deletions WHERE r2_key=?").bind(row.r2_key).run();
      } catch (e) {
        log.warn("r2.delete_failed", { count: 1, queued: true }, { err: e });
        await tripData()
          .prepare("UPDATE pending_r2_deletions SET last_error=? WHERE r2_key=?")
          .bind(String(e).slice(0, 500), row.r2_key)
          .run();
      }
    }
    return c.json({ ok: true });
  });

  app.get("/img/:name", async (c) => {
    const name = c.req.param("name");
    if (!IMG_NAME.test(name) || !hasFiles(c.env)) return err(c, 404, "Not found");
    // The trip's own photo first, then the shared catalogue's (worker/catalogue.ts): a trip that links a catalogue place shows its photo.
    const obj = (await tripFiles(c.env).get(`img/${name}`)) ?? (await sharedFiles(c.env).get(`img/${name}`));
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: {
        // WebP, or the JPEG a phone sent when its browser could not make WebP (worker/place-photos.ts).
        "content-type": obj.httpMetadata?.contentType === "image/jpeg" ? "image/jpeg" : "image/webp",
        "content-length": String(obj.size),
        "cache-control": "private, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  });

  /** A stored photo for scripts/images.ts, which has the triage token rather than a person's sign-in. */
  app.get("/triage/images/:name", async (c) => {
    const name = c.req.param("name");
    if (!IMG_NAME.test(name) || !hasFiles(c.env)) return err(c, 404, "Not found");
    const obj = await tripFiles(c.env).get(`img/${name}`);
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, { headers: { "content-type": "image/webp", "content-length": String(obj.size) } });
  });

  /**
   * A stored file (a forwarded email's ticket or PDF, or a file attached to a booking) for the triage routine, which
   * has the triage token rather than a person's sign-in: `triage-client.ts file <id>` saves it so the confirmation
   * itself can be read, not only the email's text (triage-backlog step 3c).
   */
  app.get("/triage/files/:id", async (c) => {
    const row = await tripData().prepare("SELECT filename, content_type, r2_key FROM attachments WHERE id=?").bind(c.req.param("id")).first<{ filename: string; content_type: string; r2_key: string }>();
    if (!row || !hasFiles(c.env)) return err(c, 404, "Not found");
    const obj = await tripFiles(c.env).get(row.r2_key);
    if (!obj) return err(c, 404, "Not found");
    return new Response(obj.body, {
      headers: {
        "content-type": row.content_type,
        "content-length": String(obj.size),
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  });

  /** Upload a processed photo (scripts/images.ts). WebP only, at most 2 MB. */
  app.put("/triage/images/:name", async (c) => {
    const name = c.req.param("name");
    if (!IMG_NAME.test(name)) return err(c, 400, "Name must be <12 hex>-t.webp, -m.webp or -f.webp");
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    // The cap is enforced while the body is read, as for catalogue photos (Q.15, audit R11): an honest oversized Content-Length is
    // refused before any of it is read, and a stream with no (or a false) length is cancelled at the cap.
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > PHOTO_MAX_BYTES) return err(c, 413, "Photo is over 2 MB");
    let body: Uint8Array;
    try {
      body = await readAtMost(c.req.raw.body, PHOTO_MAX_BYTES);
    } catch (e) {
      if (e instanceof BodyTooLarge) return err(c, 413, "Photo is over 2 MB");
      throw e;
    }
    if (!isWebp(body.buffer as ArrayBuffer)) return err(c, 415, "Not a WebP image");
    // Asked again before and after the put (Q.17): a photo that lands after the trip's files were removed is removed again.
    return fencedTripWrite(c, async () => {
      await tripFiles(c.env).put(`img/${name}`, body, { httpMetadata: { contentType: "image/webp" } });
      return c.json({ ok: true, name, size: body.byteLength });
    });
  });

  /** Which photos are already uploaded (so scripts/images.ts only pushes what's missing). */
  app.get("/triage/images", async (c) => {
    if (!hasFiles(c.env)) return c.json({ names: [] });
    const names: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await tripFiles(c.env).list({ prefix: "img/", cursor });
      names.push(...page.objects.map((o) => o.key.slice(4)));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return c.json({ names });
  });
}
