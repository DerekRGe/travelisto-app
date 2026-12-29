/**
 * A trip's resources (roadmap 5.6, src/shared/trip-resources.ts): links and files given to the trip for planning, read by the routine.
 *
 *   GET    /api/trip/resources            -> { resources: TripResource[] }   (owners and travelers; removed ones left out)
 *   POST   /api/trip/resources            JSON { url, title?, note? }       -> TripResource (a link; owners and travelers)
 *   POST   /api/trip/resources?filename=&note=   raw file body             -> TripResource (a file; owners and travelers)
 *   GET    /api/trip/resources/:id/file   -> the file's bytes                (owners and travelers)
 *   DELETE /api/trip/resources/:id        -> { ok: true }                    (an owner; soft: `removed_at` is set, the file stays)
 *   GET    /api/triage/resources          -> { resources: TripResource[] }   (the routine, behind the triage gate)
 *   GET    /api/triage/resources/:id/file -> the file's bytes                (the routine)
 *
 * The setup form's links are added when the trip is made (worker/trip-create.ts) and its files right after, through the portal
 * (worker/account-routes.ts, POST /api/portal/trips/:id/resources): both go through `addLink` and `addFile` here, given the new trip's
 * database and files. A file's type and size follow the rules of tickets (15 MB). What a resource says is never logged.
 *
 * Adding one is an operation (worker/idempotency.ts): with an idempotency key, the row and its receipt are stored in one batch, and a
 * file is staged first (worker/attachments.ts `stageObject`), so a request that stops halfway leaves nothing the timer does not remove.
 */
import { RESOURCE_FILE_TYPES, RESOURCE_MAX_BYTES, ResourceLinkSchema, fileNameProblem, type ResourceLink, type TripResource } from "../src/shared/trip-resources";
import { stageObject } from "./attachments";
import { markDirty, newId, now } from "./db";
import type { App, Ctx, Env } from "./env";
import { hasFiles, tripFiles, type FileStore } from "./files";
import { BodyTooLarge, err, parse, readBody } from "./http";
import { commit, entityId, operation } from "./idempotency";
import { log } from "./log";
import { fencedTripWrite } from "./trip-life";
import { withinRateLimit } from "./ratelimit";
import { tripData } from "./trip-context";

const COLS = "id, kind, url, title, note, content_type, size, added_by_id, created_at";
const noStore = { "cache-control": "no-store" } as const;
const safeName = (n: string) => n.replace(/[^\w.\- ()]+/g, "_").slice(-120) || "file";

type Row = { id: string; kind: "link" | "file"; url: string | null; title: string | null; note: string | null; content_type: string | null; size: number | null; added_by_id: string; created_at: string };
const out = (r: Row): TripResource => ({ id: r.id, kind: r.kind, url: r.url, title: r.title, note: r.note, contentType: r.content_type, size: r.size, addedBy: r.added_by_id, createdAt: r.created_at });

/** The listed resources, newest first. */
export async function listResources(db: D1Database): Promise<TripResource[]> {
  const r = await db.prepare(`SELECT ${COLS} FROM resources WHERE removed_at IS NULL ORDER BY created_at DESC, id DESC`).all<Row>();
  return r.results.map(out);
}

/** The statement that adds one link (the setup form adds its links in the batch that makes the trip's database). */
export function linkStmt(db: D1Database, link: ResourceLink, by: string, at: string = now(), id: string = newId("rs")): { stmt: D1PreparedStatement; resource: TripResource } {
  const resource: TripResource = { id, kind: "link", url: link.url, title: link.title, note: link.note, contentType: null, size: null, addedBy: by, createdAt: at };
  return { stmt: db.prepare("INSERT INTO resources (id,kind,url,title,note,added_by_id,created_at) VALUES (?,'link',?,?,?,?,?)").bind(id, link.url, link.title, link.note, by, at), resource };
}

export type FileRefusal = { status: 400 | 413; code: "type" | "empty" | "too_large" | "filename" | "length" };

/** Read and check a raw file upload: its declared type and length, its name, and at most RESOURCE_MAX_BYTES of body. */
export async function readResourceFile(req: Request, filename: string | undefined): Promise<{ bytes: Uint8Array; type: string; name: string } | FileRefusal> {
  const name = (filename ?? "").trim();
  if (fileNameProblem(name)) return { status: 400, code: "filename" };
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!(RESOURCE_FILE_TYPES as readonly string[]).includes(type)) return { status: 400, code: "type" };
  const lengthHeader = req.headers.get("content-length");
  const declared = lengthHeader === null ? undefined : Number(lengthHeader);
  if (declared !== undefined && (!Number.isSafeInteger(declared) || declared < 0)) return { status: 400, code: "length" };
  if (declared !== undefined && declared > RESOURCE_MAX_BYTES) return { status: 413, code: "too_large" };
  let bytes: Uint8Array;
  try {
    bytes = await readBody(req, RESOURCE_MAX_BYTES);
  } catch (e) {
    if (e instanceof BodyTooLarge) return { status: 413, code: "too_large" };
    throw e;
  }
  if (!bytes.byteLength) return { status: 400, code: "empty" };
  if (declared !== undefined && declared !== bytes.byteLength) return { status: 400, code: "length" };
  return { bytes, type, name };
}

type NewFile = { bytes: Uint8Array; type: string; name: string; note: string | null; by: string };

/**
 * One file, staged (its deletion queued first, then the bytes under a key no other attempt uses), and the statements that store its row
 * and take the deletion back: whoever runs them in one batch keeps the file; if they never run, the timer removes it.
 */
async function stageFile(db: D1Database, files: FileStore, f: NewFile, id: string) {
  const key = `resources/${id}-${newId("v")}-${safeName(f.name)}`;
  const at = now();
  const body = f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) as ArrayBuffer;
  const staged = await stageObject(db, files, key, id, body, f.type);
  const insert = db.prepare("INSERT INTO resources (id,kind,title,note,file_key,content_type,size,added_by_id,created_at) VALUES (?,'file',?,?,?,?,?,?,?)").bind(id, f.name.slice(0, 200), f.note, key, f.type, f.bytes.byteLength, f.by, at);
  const resource: TripResource = { id, kind: "file", url: null, title: f.name.slice(0, 200), note: f.note, contentType: f.type, size: f.bytes.byteLength, addedBy: f.by, createdAt: at };
  return { resource, key, statements: [insert, staged.keep], discard: staged.discard };
}

/** Store one file and its row, staged (the portal's files, sent just after the trip is made). `key`: where its bytes are, for `discardFile`. */
export async function addFile(db: D1Database, files: FileStore, f: NewFile): Promise<{ resource: TripResource; key: string }> {
  const staged = await stageFile(db, files, f, newId("rs"));
  try {
    await db.batch(staged.statements);
  } catch (e) {
    await staged.discard();
    throw e;
  }
  return { resource: staged.resource, key: staged.key };
}

/**
 * Undo `addFile` (roadmap Q.2): its bytes, and its row unless `bytesOnly` (the trip's database is being removed: writing to it now
 * could bring it back). For a write a delete overtook, which the route then refuses.
 */
export async function discardFile(db: D1Database, files: FileStore, added: { resource: TripResource; key: string }, bytesOnly: boolean): Promise<void> {
  await files.delete(added.key);
  if (!bytesOnly) await db.prepare("DELETE FROM resources WHERE id=? AND kind='file'").bind(added.resource.id).run();
}

const refusalWords: Record<FileRefusal["code"], string> = {
  type: "Only spreadsheets, documents, PDFs, text files and pictures can be added",
  empty: "The file is empty",
  too_large: "Files can be up to 15 MB",
  filename: "A file name is required (200 characters at most, no control characters)",
  length: "Content-Length does not match the file",
};
export const refuseFile = (c: Ctx, r: FileRefusal) => c.json({ error: refusalWords[r.code], code: r.code }, r.status, noStore);

/** A note given with a file upload, from the query: trimmed, 500 characters at most, empty is none. */
export function noteParam(raw: string | undefined): string | null | "invalid" {
  const v = (raw ?? "").trim();
  if (!v) return null;
  return v.length > 500 || /[\p{Cc}<>]/u.test(v) ? "invalid" : v;
}

/** A file's bytes, served so a browser never runs it: as an attachment, sandboxed, with its stored type. */
async function serveFile(env: Env, id: string): Promise<Response | null> {
  const row = await tripData().prepare("SELECT title, file_key, content_type FROM resources WHERE id=? AND kind='file' AND removed_at IS NULL").bind(id).first<{ title: string | null; file_key: string; content_type: string }>();
  if (!row || !hasFiles(env)) return null;
  const obj = await tripFiles(env).get(row.file_key);
  if (!obj) return null;
  return new Response(obj.body, {
    headers: {
      "content-type": row.content_type,
      "content-length": String(obj.size),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.title ?? "file")}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox",
    },
  });
}

export function registerResourceRoutes(app: App) {
  app.get("/trip/resources", async (c) => c.json({ resources: await listResources(tripData()) }, 200, noStore));

  // An operation (a link, or a file whose name and note are in the query, so part of its fingerprint).
  app.post("/trip/resources", operation({ maxBytes: RESOURCE_MAX_BYTES, tooLarge: refusalWords.too_large }), async (c) => {
    const by = c.get("userId");
    const isJson = (c.req.header("content-type") ?? "").split(";", 1)[0].trim().toLowerCase() === "application/json";
    if (isJson) {
      const [link, bad] = await parse(c, ResourceLinkSchema);
      if (bad) return bad;
      const { stmt, resource } = linkStmt(tripData(), link, by, now(), entityId(c, "rs"));
      const done = await commit(c, [stmt], { status: 201, body: resource, headers: noStore });
      if (done.kind === "stored") {
        await markDirty(tripData());
        log.info("trip.resource_added", { kind: "link" });
      }
      return done.response;
    }
    if (!hasFiles(c.env)) return c.json({ error: "File storage isn't set up yet" }, 503);
    if (!(await withinRateLimit(c.env.DB, `${by}:uploads`, 12))) {
      c.header("Retry-After", "60");
      return err(c, 429, "Too many uploads; try again in a minute");
    }
    const note = noteParam(c.req.query("note"));
    if (note === "invalid") return err(c, 400, "note: 500 characters at most, no control characters or angle brackets");
    const file = await readResourceFile(c.req.raw, c.req.query("filename"));
    if ("code" in file) return refuseFile(c, file);
    // The body may have taken minutes: the trip is asked again, fresh, before the write and after it (Q.17, worker/trip-life.ts).
    return fencedTripWrite(c, async () => {
      const staged = await stageFile(tripData(), tripFiles(c.env), { ...file, note, by }, entityId(c, "rs"));
      const done = await commit(c, staged.statements, { status: 201, body: staged.resource, headers: noStore }, { discard: staged.discard });
      if (done.kind === "stored") {
        await markDirty(tripData());
        log.info("trip.resource_added", { kind: "file" });
      }
      return done.response;
    });
  });

  app.get("/trip/resources/:id/file", async (c) => (await serveFile(c.env, c.req.param("id"))) ?? err(c, 404, "Not found"));

  app.delete("/trip/resources/:id", async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can remove a resource");
    const r = await tripData().prepare("UPDATE resources SET removed_at=? WHERE id=? AND removed_at IS NULL").bind(now(), c.req.param("id")).run();
    if (!r.meta.changes) return err(c, 404, "Not found");
    log.info("trip.resource_removed", {});
    return c.json({ ok: true }, 200, noStore);
  });
}

/** GET /api/triage/resources: the routine's read of the trip's resources (registered with the triage routes, worker/triage.ts). */
export const triageResources = async (c: Ctx) => c.json({ resources: await listResources(tripData()) }, 200, noStore);
/** GET /api/triage/resources/:id/file: one file's bytes for the routine. */
export const triageResourceFile = async (c: Ctx) => (await serveFile(c.env, c.req.param("id") ?? "")) ?? err(c, 404, "Not found");
