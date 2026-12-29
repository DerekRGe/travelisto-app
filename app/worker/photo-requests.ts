/**
 * "Request a new photo" (decided 2026-12-10; src/shared/photo-requests.ts, migration 0100).
 *
 *   POST   /api/photo-requests       { item_id, reason?, file? }   -> the request (201), or the one already open for the item (200)
 *   DELETE /api/photo-requests/:id                                 -> the request, cancelled (its requester or a trip owner)
 *   POST   /api/triage/photo-requests/closed   { closed: [{ id, outcome: "replaced", file } | { id, outcome: "kept", note? }] }
 *
 * Travelers only (userAuth refuses followers both writes, and GET /api/state is the only way to read them). One open request per
 * item: a second person asking gets the first one's request back, unchanged, so nobody's reason is overwritten. A request is about
 * the photo the item shows in the plan people see (its published version): `file` must be that photo, and absent only where it shows
 * none (409 otherwise: the person looked at a photo that has since changed). Each write is an operation (worker/idempotency.ts): a retry
 * with the same key is the same request, because its id is made from the sender and the key, and every answer it gives (the new request,
 * or the one already open) is its receipt. A new request, its receipt and the mark that wakes the routine are stored in one batch.
 *
 * The routine reads the open ones in GET /api/triage/pending (`photo_requests`), each with `tried`: every photo this item has
 * already shown and had replaced or asked about, so a run never brings one back. It changes the photo through the plan routes (the
 * photo row is the plan's) and publishes, then closes the request here: `replaced` with the new file, which the item must show in the
 * published plan and which may not be the old one or any tried one; or `kept` with one sentence, which the app shows. Nothing here
 * writes the plan. Each close is decided by its own update: one cancelled meanwhile is reported unmatched, never closed.
 * The reason is typed personal text: it is stored and sent back, and never logged.
 */
import { z } from "zod";
import { cleanPhotoReason, PHOTO_REQUEST_NOTE_MAX, PHOTO_REQUEST_REASON_MAX, PHOTO_REQUEST_SHOWN_DAYS, type PhotoRequest, type PhotoRequestStatus } from "../src/shared/photo-requests";
import { IMAGE_FILE } from "../src/shared/schema";
import { isAdmin } from "./auth";
import { requireKnownTarget, shownPhotos } from "./catalog";
import { all, metaStmt, now } from "./db";
import type { App, Ctx } from "./env";
import { err, parse, targetId } from "./http";
import { commit, commitIfChanged, entityId, operation } from "./idempotency";
import { log } from "./log";
import { nameOf } from "./people";
import { noteWaitingWork, tripData } from "./trip-context";

interface Raw {
  id: string;
  item_id: string;
  status: PhotoRequestStatus;
  file: string | null;
  reason: string;
  requested_by_id: string;
  created_at: string;
  closed_at: string | null;
  closed_by_id: string | null;
  new_file: string | null;
  note: string | null;
}
const COLS = "id,item_id,status,file,reason,requested_by_id,created_at,closed_at,closed_by_id,new_file,note";
const out = (r: Raw): PhotoRequest => ({
  id: r.id,
  item_id: r.item_id,
  status: r.status,
  ...(r.file ? { file: r.file } : {}),
  reason: r.reason,
  requested_by: r.requested_by_id,
  requested_by_name: nameOf(r.requested_by_id),
  created_at: r.created_at,
  ...(r.closed_at ? { closed_at: r.closed_at } : {}),
  ...(r.new_file ? { new_file: r.new_file } : {}),
  ...(r.note ? { note: r.note } : {}),
});

const file = z.string().regex(IMAGE_FILE, "file: 12 lowercase hex characters");
const create = z
  .object({
    item_id: targetId,
    reason: z
      .string()
      .transform(cleanPhotoReason)
      .pipe(z.string().max(PHOTO_REQUEST_REASON_MAX, `reason: at most ${PHOTO_REQUEST_REASON_MAX} characters`))
      .default(""),
    file: file.optional(),
  })
  .strict();
const closedBody = z
  .object({
    closed: z
      .array(
        z.discriminatedUnion("outcome", [
          z.object({ id: z.string().min(1).max(100), outcome: z.literal("replaced"), file }).strict(),
          z.object({ id: z.string().min(1).max(100), outcome: z.literal("kept"), note: z.string().trim().max(PHOTO_REQUEST_NOTE_MAX).optional() }).strict(),
        ]),
      )
      .min(1)
      .max(100),
  })
  .strict();

const find = (id: string) => tripData().prepare(`SELECT ${COLS} FROM photo_requests WHERE id=?`).bind(id).first<Raw>();
const openFor = (item: string) => tripData().prepare(`SELECT ${COLS} FROM photo_requests WHERE item_id=? AND status='open'`).bind(item).first<Raw>();

/** For /api/state (travelers): the open requests and the ones answered lately. Fails soft, so a trip database ahead of migration 0100 still loads. */
export async function photoRequestState(db: D1Database, t = Date.now()): Promise<{ photo_requests: PhotoRequest[] }> {
  try {
    const since = new Date(t - PHOTO_REQUEST_SHOWN_DAYS * 86_400_000).toISOString();
    const rows = await all<Raw>(db, `SELECT ${COLS} FROM photo_requests WHERE status='open' OR (status IN ('replaced','kept') AND closed_at >= ?) ORDER BY created_at ASC, id ASC`, since);
    return { photo_requests: rows.map(out) };
  } catch (e) {
    log.warn("db.read_degraded", { part: "photo_requests" }, { err: e });
    return { photo_requests: [] };
  }
}

/** A request as the routine reads it: with every photo the item has already shown and had asked about or replaced. */
export type PendingPhotoRequest = PhotoRequest & { tried: string[] };

/**
 * The open requests, each with `tried`: its own photo, and every photo an answered request for the item was about (`file`) or put in
 * its place (`new_file`, which a request for a first photo has with no `file`). Throws when the table can't be read.
 */
async function readPending(db: D1Database): Promise<PendingPhotoRequest[]> {
  const open = await all<Raw>(db, `SELECT ${COLS} FROM photo_requests WHERE status='open' ORDER BY created_at ASC, id ASC`);
  if (!open.length) return [];
  const past = await all<{ item_id: string; file: string | null; new_file: string | null }>(
    db,
    "SELECT item_id, file, new_file FROM photo_requests WHERE status IN ('replaced','kept') ORDER BY created_at ASC, id ASC",
  );
  return open.map((r) => {
    const before = past.filter((p) => p.item_id === r.item_id).flatMap((p) => [p.file, p.new_file]);
    return { ...out(r), tried: [...new Set([r.file, ...before].filter((f): f is string => !!f))] };
  });
}

/** For GET /api/triage/pending. Fails soft, like the state; closing a request (below) reads strictly. */
export async function pendingPhotoRequests(db: D1Database): Promise<PendingPhotoRequest[]> {
  try {
    return await readPending(db);
  } catch (e) {
    log.warn("db.read_degraded", { part: "photo_requests" }, { err: e });
    return [];
  }
}

/** The photo each item shows in the plan people see, or the answer when that plan can't be read (503: the app and the routine try again). */
async function photosShown(c: Ctx): Promise<ReadonlyMap<string, string> | Response> {
  try {
    return await shownPhotos(c);
  } catch (e) {
    log.error("db.read_failed", e, { part: "catalog" });
    return err(c, 503, "Content catalogue is temporarily unavailable");
  }
}

export function registerPhotoRequestRoutes(app: App) {
  app.post("/photo-requests", operation(), async (c) => {
    const [d, bad] = await parse(c, create);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.item_id, "items");
    if (unknown) return unknown;
    // A request is about the photo the person saw. If the item shows another one now (or one where it showed none), it is not:
    // refused, and the app shows the item as it is now.
    const photos = await photosShown(c);
    if (photos instanceof Response) return photos;
    const shown = photos.get(d.item_id);
    if (d.file !== shown) return err(c, 409, shown ? "This place shows another photo now: look at it, and ask again if it isn't right" : "This place doesn't show that photo any more");
    // One open request per item: the second person is shown the first one's. That answer is this key's receipt too, so a retry after
    // the request was answered is shown it again and never makes a second one.
    const had = await openFor(d.item_id);
    if (had) return (await commit(c, [], { status: 200, body: out(had) })).response;
    const db = tripData();
    const row: Raw = { id: entityId(c, "pr"), item_id: d.item_id, status: "open", file: d.file ?? null, reason: d.reason, requested_by_id: c.get("userId"), created_at: now(), closed_at: null, closed_by_id: null, new_file: null, note: null };
    const insert = db.prepare("INSERT INTO photo_requests (id,item_id,status,file,reason,requested_by_id,created_at) VALUES (?,?,'open',?,?,?,?)").bind(row.id, row.item_id, row.file, row.reason, row.requested_by_id, row.created_at);
    try {
      // The request, the mark that wakes the routine, and the receipt: one batch, so none is stored without the others.
      const done = await commit(c, [insert, metaStmt(db, "triage_dirty_at", row.created_at)], { status: 201, body: out(row) });
      if (done.kind === "stored") noteWaitingWork();
      return done.response;
    } catch (e) {
      // Another person's request for this item went in between the read above and this batch (the index of migration 0100 let one
      // in), and nothing of this one was stored. Its retry, with the same key, is answered with that request and a receipt.
      if (await openFor(d.item_id).catch(() => null)) return err(c, 503, "Someone asked about this photo at the same moment: try again");
      throw e;
    }
  });

  app.delete("/photo-requests/:id", operation(), async (c) => {
    const row = await find(c.req.param("id"));
    if (!row) return err(c, 404, "Not found");
    if (row.requested_by_id !== c.get("userId") && !isAdmin(c)) return err(c, 403, "Only the person who asked, or a trip owner, can cancel this request");
    if (row.status === "cancelled") return c.json(out(row));
    if (row.status !== "open") return err(c, 409, "This request has already been answered");
    const next: Raw = { ...row, status: "cancelled", closed_at: now(), closed_by_id: c.get("userId") };
    const update = tripData().prepare("UPDATE photo_requests SET status='cancelled', closed_at=?, closed_by_id=? WHERE id=? AND status='open'").bind(next.closed_at, next.closed_by_id, row.id);
    // The update decides: if the routine answered it (or someone cancelled it) since the read above, it changed nothing, and the answer says what happened.
    const done = await commitIfChanged(c, [update], { status: 200, body: out(next) });
    if (done.kind !== "unchanged") return done.response;
    const after = await find(row.id);
    if (after?.status === "cancelled") return c.json(out(after));
    return err(c, 409, "This request has already been answered");
  });

  // The routine answered these requests. `replaced`: the published plan now shows `file`, a photo the item has not shown before. `kept`: no better one.
  app.post("/triage/photo-requests/closed", async (c) => {
    const [d, bad] = await parse(c, closedBody);
    if (bad) return bad;
    const db = tripData();
    // Read strictly: a database that can't be read (or is ahead of migration 0100) is a 503 to retry, never "nothing matched".
    let pending: Map<string, PendingPhotoRequest>;
    try {
      pending = new Map((await readPending(db)).map((r) => [r.id, r]));
    } catch (e) {
      log.error("db.read_failed", e, { part: "photo_requests" });
      return err(c, 503, "Photo requests can't be read right now: try again");
    }
    const replacing = d.closed.some((a) => a.outcome === "replaced" && pending.has(a.id));
    const photos = replacing ? await photosShown(c) : new Map<string, string>();
    if (photos instanceof Response) return photos;
    const at = now();
    const unmatched: string[] = [];
    const refused: { id: string; why: string }[] = [];
    const stmts: D1PreparedStatement[] = [];
    const sent: string[] = [];
    const seen = new Set<string>();
    for (const a of d.closed) {
      const open = pending.get(a.id);
      if (seen.has(a.id)) refused.push({ id: a.id, why: "Listed more than once: a request is closed once" });
      else if (!open) unmatched.push(a.id);
      else if (a.outcome === "replaced" && open.tried.includes(a.file)) refused.push({ id: a.id, why: "This item has already shown that photo: choose a different one, or close the request as kept" });
      else if (a.outcome === "replaced" && photos.get(open.item_id) !== a.file) refused.push({ id: a.id, why: "The published plan doesn't show that photo for this item yet: publish the draft with it, then close the request" });
      else {
        sent.push(a.id);
        stmts.push(
          a.outcome === "replaced"
            ? db.prepare("UPDATE photo_requests SET status='replaced', closed_at=?, new_file=? WHERE id=? AND status='open'").bind(at, a.file, a.id)
            : db.prepare("UPDATE photo_requests SET status='kept', closed_at=?, note=? WHERE id=? AND status='open'").bind(at, a.note || null, a.id),
        );
      }
      seen.add(a.id);
    }
    // Each update decides: one that changed nothing was cancelled (or closed) since the read above, and is reported unmatched.
    const results = stmts.length ? await db.batch(stmts) : [];
    let closed = 0;
    results.forEach((r, i) => {
      if ((r.meta.changes ?? 0) > 0) closed++;
      else unmatched.push(sent[i]);
    });
    return c.json({ ok: true, closed, unmatched, refused });
  });
}
