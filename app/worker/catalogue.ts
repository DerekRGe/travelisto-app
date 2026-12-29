/**
 * The shared place and photo catalogue's routes (roadmap 3.5, docs/development/architecture.md §4). The catalogue lives in the shared database
 * (migration 0064) and in R2 under `shared/img/`; these routes read and write ONLY those, through `env.DB` and `sharedFiles`. They are
 * answered on a trip's address like the rest of the API (so a trip's members use them), and never touch a trip's own database: what a
 * trip decided about a place stays in its plan, which points here with a `catalog_id` (src/shared/plan/catalogue.ts resolves it when
 * the plan is built).
 *
 *   members (owners and travelers; followers are refused by the membership gate, like the rest of the people layer):
 *     GET  /api/catalogue/places?q=&near=lat,lng&kind=&limit=   search; at most 50, nearest first when `near` is given
 *     GET  /api/catalogue/places/:id                            one place with its photos' records
 *     POST /api/catalogue/places                                add a place; a place already there (same name within 150 m) is returned, not duplicated
 *     POST /api/catalogue/places/:id/photos                     attach a photo record (its bytes must already be in the shared store): a platform admin only
 *   triage (bearer token): the same four under /api/triage/catalogue/..., plus
 *     PUT  /api/triage/catalogue/photos/:name                   a photo's WebP bytes to shared/img/ (what PUT /api/triage/images/:name does for a trip)
 *     POST /api/triage/catalogue/seed                           create-or-match up to 20 places from a plan's seed (seedCatalogueFromSource)
 *   operator (platform admin or the admin token; gated by worker/admin-trip-db.ts before the membership gate):
 *     POST   /api/admin/catalogue/places/:id/photos             as the member route
 *     GET    /api/admin/catalogue/places[/:id]                  the search and one place, as the member routes (the admin screen reads these)
 *     PUT    /api/admin/catalogue/places/:id                    change a place's facts
 *     DELETE /api/admin/catalogue/places/:id                    delete a place
 *     DELETE /api/admin/catalogue/places/:id/photos/:file       detach a photo from a place
 *     PUT    /api/admin/catalogue/photos/:file                  change a photo's record (credit, licence, permission, evidence), checked by the same schema as adding one
 *     POST   /api/admin/catalogue/seed                          as the triage seed
 *
 * Why change and delete are the operator's: other trips link to a place by its id, and this Worker cannot see their plans from here
 * (each is a database of its own). Changing a place changes what those trips show at their next publish, and deleting one makes their
 * next publish report the link as broken (applyCatalogue says so). That is loud, not silent, but it is not something to do casually.
 *
 * Photos (their bytes, their records and their links to places) are the operator's alone: the triage token, a platform admin, or the
 * admin token. A run token is the routine working on ONE trip, and a traveler is a member of one trip, but a place's photos are shown
 * to every trip whose plan links it (worker/plan/catalogue-data.ts), and a photo's name is a hash of its source, so predictable. Left
 * to them, trip A could pre-place bytes under the name trip B's photo will use, add a picture to a place B links, or settle the credit
 * and permission of B's unresolved photo. `photoWriter` refuses them (403); the seed refuses a run token's entries that carry a photo.
 * Nothing but the importer (scripts/import/catalogue.ts, run by the operator) writes photos today; the app's picker only reads them.
 *
 * Only public facts go in: the schemas (src/shared/catalogue.ts) are strict, so a key that is not one (a note, a price, a reason) is refused.
 */
import { CATALOG_ID, IMAGE_FILE } from "../src/shared/schema";
import { CatalogPhotoInput, CatalogPlaceInput, type CatalogPhoto, type CatalogPlace, DUPLICATE_METRES, isSamePlace, MAX_SEED_ENTRIES, nameKey, SeedEntry } from "../src/shared/catalogue";
import { showablePhoto } from "../src/shared/plan/catalogue";
import { photoRuleOf, photoRuleProblems } from "../src/shared/photo-rule";
import { z } from "zod";
import { IMG_NAME, isWebp } from "./attachments";
import type { App, Ctx, Env } from "./env";
import { hasGrant } from "./accounts";
import { hasFiles, sharedFiles } from "./files";
import { BodyTooLarge, err, parse, readAtMost } from "./http";
import { log } from "./log";

// ---------- rows ----------
interface PlaceRow {
  id: string;
  kind: CatalogPlace["kind"];
  name_en: string;
  name_local: string | null;
  address_local: string | null;
  lat: number;
  lng: number;
  locality: string | null;
  country: string | null;
  visit_minutes: number | null;
  url: string | null;
}
const PLACE_COLS = "id, kind, name_en, name_local, address_local, lat, lng, locality, country, visit_minutes, url";

/** A row as the API returns it: absent facts are left out, not null. */
export function placeOf(r: PlaceRow): CatalogPlace {
  const out: Record<string, unknown> = { id: r.id, kind: r.kind, name_en: r.name_en, lat: r.lat, lng: r.lng };
  for (const k of ["name_local", "address_local", "locality", "country", "visit_minutes", "url"] as const) if (r[k] !== null) out[k] = r[k];
  return out as unknown as CatalogPlace;
}

type PhotoRow = { file: string; kind: string | null; credit: string | null; license: string | null; source_url: string | null; title: string | null; creator: string | null; license_url: string | null; modifications: string | null; permission: CatalogPhoto["permission"]; evidence: string | null; checked_on: string | null };
export const PHOTO_COLS = "p.file, p.kind, p.credit, p.license, p.source_url, p.title, p.creator, p.license_url, p.modifications, p.permission, p.evidence, p.checked_on";

export function photoOf(r: PhotoRow): CatalogPhoto {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (v !== null) out[k] = v;
  return out as unknown as CatalogPhoto;
}

const newPlaceId = () => `cp-${[...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const actor = (c: Ctx): string => (c.req.path.startsWith("/api/triage/") ? "triage" : ((c.get("userId") as string | undefined) || "import"));
const validId = (id: string | undefined): id is string => !!id && CATALOG_ID.test(id);

/**
 * May this request write the shared photos? The operator only: on /api/triage/ the triage token (a run token is refused), on
 * /api/admin/ whoever passed that gate, and on the member path a signed-in platform admin. Undefined = yes; else the refusal.
 */
async function photoWriter(c: Ctx): Promise<Response | undefined> {
  const path = c.req.path;
  let ok: boolean;
  if (path.startsWith("/api/admin/")) ok = true;
  else if (path.startsWith("/api/triage/")) ok = !c.get("agentRun");
  else {
    const userId = c.get("userId") as string | undefined;
    ok = !!userId && (await hasGrant(c.env, userId, "platform.admin"));
  }
  if (ok) return undefined;
  log.reject("not_admin");
  return err(c, 403, "Photos in the shared catalogue are added by the operator");
}

// ---------- duplicates ----------
/** A box around a point a little wider than DUPLICATE_METRES, in degrees (longitude degrees shrink away from the equator). */
function box(lat: number, lng: number, degrees: number) {
  const dLng = Math.min(180, degrees / Math.max(Math.cos((lat * Math.PI) / 180), 0.05));
  return [lat - degrees, lat + degrees, lng - dLng, lng + dLng] as const;
}

/** The place already in the catalogue that `input` is, if any: same name (or same local name) within DUPLICATE_METRES. */
async function findDuplicate(db: D1Database, input: Pick<CatalogPlaceInput, "name_en" | "name_local" | "lat" | "lng">, alsoIn: CatalogPlace[] = []): Promise<CatalogPlace | undefined> {
  const [a, b, x, y] = box(input.lat, input.lng, (DUPLICATE_METRES * 1.5) / 111_000);
  const { results } = await db.prepare(`SELECT ${PLACE_COLS} FROM catalog_places WHERE lat BETWEEN ?1 AND ?2 AND lng BETWEEN ?3 AND ?4 LIMIT 50`).bind(a, b, x, y).all<PlaceRow>();
  return [...results.map(placeOf), ...alsoIn].find((p) => isSamePlace(input, p));
}

const insertPlace = (db: D1Database, id: string, p: CatalogPlaceInput, by: string, at: string) =>
  db
    .prepare(`INSERT INTO catalog_places (id, kind, name_en, name_key, name_local, address_local, lat, lng, locality, country, visit_minutes, url, created_at, created_by_id, updated_at, updated_by_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?13,?14)`)
    .bind(id, p.kind, p.name_en, nameKey(p.name_en), p.name_local ?? null, p.address_local ?? null, p.lat, p.lng, p.locality ?? null, p.country ?? null, p.visit_minutes ?? null, p.url ?? null, at, by);

// ---------- photos ----------
const SIZES = ["t", "m", "f"] as const;
/** Are all three sizes of a photo in the shared store? A record without bytes would be a broken picture on every trip that links the place. */
async function hasBytes(env: Env, file: string): Promise<boolean> {
  const store = sharedFiles(env);
  return (await Promise.all(SIZES.map((s) => store.head(`img/${file}-${s}.webp`)))).every(Boolean);
}

/**
 * The statements that store a photo's record (once per file: a record already there is kept, unless it is still `unresolved`, which a
 * resolved record replaces) and link it to a place after the ones it already has.
 */
function photoStatements(db: D1Database, placeId: string, p: CatalogPhoto, by: string, at: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO catalog_photos (file, kind, credit, license, source_url, title, creator, license_url, modifications, permission, evidence, checked_on, created_at, created_by_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
         ON CONFLICT(file) DO UPDATE SET kind=excluded.kind, credit=excluded.credit, license=excluded.license, source_url=excluded.source_url, title=excluded.title, creator=excluded.creator, license_url=excluded.license_url, modifications=excluded.modifications, permission=excluded.permission, evidence=excluded.evidence, checked_on=excluded.checked_on
         WHERE catalog_photos.permission='unresolved'`,
      )
      .bind(p.file, p.kind ?? null, p.credit ?? null, p.license ?? null, p.source_url ?? null, p.title ?? null, p.creator ?? null, p.license_url ?? null, p.modifications ?? null, p.permission, p.evidence ?? null, p.checked_on ?? null, at, by),
    db
      .prepare("INSERT OR IGNORE INTO catalog_place_photos (place_id, file, position) VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM catalog_place_photos WHERE place_id=?1))")
      .bind(placeId, p.file),
  ];
}

async function photosOf(db: D1Database, placeId: string): Promise<CatalogPhoto[]> {
  const { results } = await db.prepare(`SELECT ${PHOTO_COLS} FROM catalog_place_photos l JOIN catalog_photos p ON p.file=l.file WHERE l.place_id=? ORDER BY l.position`).bind(placeId).all<PhotoRow>();
  return results.map(photoOf);
}

// ---------- search ----------
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const SEARCH_MAX = 50;

async function search(c: Ctx) {
  const q = c.req.query("q")?.trim() ?? "";
  const kind = c.req.query("kind");
  const near = c.req.query("near");
  const limit = Math.min(SEARCH_MAX, Math.max(1, Number(c.req.query("limit") ?? 20) || 20));
  if (kind !== undefined && !CatalogPlaceInput.shape.kind.safeParse(kind).success) return err(c, 400, "kind: not a kind of place");
  let at: { lat: number; lng: number } | undefined;
  if (near !== undefined) {
    const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(near);
    const lat = m ? Number(m[1]) : NaN;
    const lng = m ? Number(m[2]) : NaN;
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return err(c, 400, "near: use lat,lng, e.g. near=12.34,56.78");
    at = { lat, lng };
  }
  const where: string[] = [];
  const binds: unknown[] = [];
  const add = (sql: string, ...v: unknown[]) => {
    where.push(sql);
    binds.push(...v);
  };
  if (kind) add("kind = ?", kind);
  if (q) {
    const key = nameKey(q);
    add("(name_key LIKE ? ESCAPE '\\' OR name_local LIKE ? ESCAPE '\\' OR locality LIKE ? ESCAPE '\\')", `%${likeEscape(key || q)}%`, `%${likeEscape(q)}%`, `%${likeEscape(q)}%`);
  }
  let order = "ORDER BY name_key, id";
  if (at) {
    const [a, b, x, y] = box(at.lat, at.lng, 0.3);
    add("lat BETWEEN ? AND ?", a, b);
    add("lng BETWEEN ? AND ?", x, y);
    order = "ORDER BY ((lat - ?) * (lat - ?) + (lng - ?) * (lng - ?)), name_key";
  }
  if (at) binds.push(at.lat, at.lat, at.lng, at.lng);
  const { results } = await c.env.DB.prepare(`SELECT ${PLACE_COLS} FROM catalog_places ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ${order} LIMIT ${limit}`).bind(...binds).all<PlaceRow>();
  const places = results.map(placeOf);
  // Each place's picture: its first photo that may be shown (one more statement for the whole page).
  const pictures = new Map<string, { file: string; credit?: string }>();
  if (places.length) {
    const marks = places.map((_, i) => `?${i + 1}`).join(",");
    const rows = await c.env.DB.prepare(`SELECT l.place_id, ${PHOTO_COLS} FROM catalog_place_photos l JOIN catalog_photos p ON p.file=l.file WHERE l.place_id IN (${marks}) ORDER BY l.place_id, l.position`).bind(...places.map((p) => p.id)).all<PhotoRow & { place_id: string }>();
    const by = new Map<string, CatalogPhoto[]>();
    for (const r of rows.results) by.set(r.place_id, [...(by.get(r.place_id) ?? []), photoOf(r)]);
    for (const [id, list] of by) {
      const p = showablePhoto(list);
      if (p) pictures.set(id, { file: p.file, ...(p.credit ? { credit: p.credit } : {}) });
    }
  }
  return c.json({ places: places.map((p) => ({ ...p, photo: pictures.get(p.id) ?? null })) }, 200, { "cache-control": "private, no-store" });
}

// ---------- seed ----------
const seedBody = z.strictObject({ entries: z.array(z.unknown()).min(1).max(MAX_SEED_ENTRIES) });

/** The record the catalogue holds for a file, if any: keeping its basis is not a new photo. */
async function storedPhoto(db: D1Database, file: string): Promise<{ file: string; permission: string } | null> {
  return db.prepare("SELECT file, permission FROM catalog_photos WHERE file=?").bind(file).first<{ file: string; permission: string }>();
}

/** A 400 when the deployment's photo rule (PHOTO_RULE, src/shared/photo-rule.ts) does not take this record as a new or changed one. */
async function photoRuleRefusal(c: Ctx, photo: CatalogPhoto): Promise<Response | undefined> {
  const problems = photoRuleProblems(photo, photoRuleOf(c.env.PHOTO_RULE), await storedPhoto(c.env.DB, photo.file));
  return problems.length ? c.json({ error: problems.join("; "), problems }, 400) : undefined;
}

async function seed(c: Ctx) {
  const [body, bad] = await parse(c, seedBody);
  if (bad) return bad;
  const entries: SeedEntry[] = [];
  const problems: string[] = [];
  body.entries.forEach((e, i) => {
    const r = SeedEntry.safeParse(e);
    if (r.success) entries.push(r.data);
    else problems.push(`entries.${i}: ${r.error.issues.map((x) => `${x.path.join(".") || "entry"}: ${x.message}`).join("; ")}`);
  });
  if (problems.length) return err(c, 400, problems.join(" | "));
  if (new Set(entries.map((e) => e.item_id)).size !== entries.length) return err(c, 400, "entries: an item_id appears twice");
  if (entries.some((e) => e.photo)) {
    const refused = await photoWriter(c);
    if (refused) return refused;
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
  }

  const by = actor(c);
  const at = new Date().toISOString();
  const db = c.env.DB;
  const rule = photoRuleOf(c.env.PHOTO_RULE);
  const ids: Record<string, string> = {};
  const made: CatalogPlace[] = [];
  const skippedPhotos: string[] = [];
  const stmts: D1PreparedStatement[] = [];
  let matched = 0;
  for (const e of entries) {
    const existing = await findDuplicate(db, e.place, made);
    let id: string;
    if (existing) {
      id = existing.id;
      matched++;
    } else {
      id = newPlaceId();
      made.push({ id, ...e.place });
      stmts.push(insertPlace(db, id, e.place, by, at));
    }
    ids[e.item_id] = id;
    if (e.photo) {
      // A photo the deployment's rule does not take as a new one (src/shared/photo-rule.ts) is left out; its place still goes in.
      if (photoRuleProblems(e.photo, rule, await storedPhoto(db, e.photo.file)).length) skippedPhotos.push(e.item_id);
      else if (await hasBytes(c.env, e.photo.file)) stmts.push(...photoStatements(db, id, e.photo, by, at));
      else skippedPhotos.push(e.item_id);
    }
  }
  if (stmts.length) await db.batch(stmts);
  log.info("catalogue.write", { action: "seed", count: entries.length }, { outcome: "ok" });
  return c.json({ ids, created: made.length, matched, photos_skipped: skippedPhotos }, 200, { "cache-control": "no-store" });
}

/** A catalogue photo is at most 2 MB. */
const PHOTO_MAX_BYTES = 2 * 1024 * 1024;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
}

// ---------- routes ----------
export function registerCatalogueRoutes(app: App) {
  // The admin screen (src/portal/CataloguePage.tsx) reads under /admin/catalogue: that gate (a platform admin) comes before the trip-membership gate, which the portal has no trip for.
  for (const prefix of ["/catalogue", "/triage/catalogue", "/admin/catalogue"]) {
    app.get(`${prefix}/places`, search);

    app.get(`${prefix}/places/:id`, async (c) => {
      const id = c.req.param("id");
      if (!validId(id)) return err(c, 404, "Not found");
      const row = await c.env.DB.prepare(`SELECT ${PLACE_COLS} FROM catalog_places WHERE id=?`).bind(id).first<PlaceRow>();
      if (!row) return err(c, 404, "Not found");
      return c.json({ place: placeOf(row), photos: await photosOf(c.env.DB, id) }, 200, { "cache-control": "private, no-store" });
    });

    // A place already there is the answer (200, `existing: true`), not an error: the picker uses whichever place comes back.
    if (prefix !== "/admin/catalogue") app.post(`${prefix}/places`, async (c) => {
      const [input, bad] = await parse(c, CatalogPlaceInput);
      if (bad) return bad;
      const dup = await findDuplicate(c.env.DB, input);
      if (dup) return c.json({ place: dup, existing: true });
      const id = newPlaceId();
      await insertPlace(c.env.DB, id, input, actor(c), new Date().toISOString()).run();
      log.info("catalogue.write", { action: "place_added", count: 1 }, { outcome: "ok" });
      return c.json({ place: { id, ...input }, existing: false }, 201);
    });

  }

  for (const prefix of ["/catalogue", "/triage/catalogue", "/admin/catalogue"]) {
    app.post(`${prefix}/places/:id/photos`, async (c) => {
      const id = c.req.param("id");
      if (!validId(id)) return err(c, 404, "Not found");
      const refused = await photoWriter(c);
      if (refused) return refused;
      if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
      const [photo, bad] = await parse(c, CatalogPhotoInput);
      if (bad) return bad;
      const ruled = await photoRuleRefusal(c, photo);
      if (ruled) return ruled;
      if (!(await c.env.DB.prepare("SELECT 1 AS x FROM catalog_places WHERE id=?").bind(id).first())) return err(c, 404, "Not found");
      if (!(await hasBytes(c.env, photo.file))) return err(c, 409, `The photo's files are not in the shared store yet: upload ${photo.file}-t.webp, -m.webp and -f.webp first`);
      await c.env.DB.batch(photoStatements(c.env.DB, id, photo, actor(c), new Date().toISOString()));
      log.info("catalogue.write", { action: "photo_added", count: 1 }, { outcome: "ok" });
      return c.json({ photos: await photosOf(c.env.DB, id) }, 201);
    });
  }

  // The photo's bytes, the way PUT /api/triage/images/:name stores a trip's: WebP only, at most 2 MB.
  app.put("/triage/catalogue/photos/:name", async (c) => {
    const name = c.req.param("name");
    if (!IMG_NAME.test(name)) return err(c, 400, "Name must be <12 hex>-t.webp, -m.webp or -f.webp");
    const refused = await photoWriter(c);
    if (refused) return refused;
    if (!hasFiles(c.env)) return err(c, 503, "File storage isn't set up yet");
    // The cap is enforced while the body is read (Q.15, audit R11): an honest oversized Content-Length is refused before any of it is
    // read, and a stream with no (or a false) length is cancelled at the cap, so no more than the cap plus one chunk is ever held.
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
    // Create-only: R2 writes only when nothing is under the key, check and write in one step, so two uploads racing for a key
    // cannot both win. (The name is a hash of the source photo, not of these bytes, so the server cannot make keys content-addressed.)
    const store = sharedFiles(c.env);
    const key = `img/${name}`;
    const created = await store.put(key, body, { httpMetadata: { contentType: "image/webp" }, onlyIf: { etagDoesNotMatch: "*" } });
    if (!created) {
      // Taken: the same bytes again is a retry and succeeds; other bytes are refused and the stored image stays.
      const existing = await store.get(key);
      if (!existing) return err(c, 409, "Another upload of this photo is in progress: retry");
      if (!sameBytes(new Uint8Array(await existing.arrayBuffer()), body)) {
        log.info("catalogue.write", { action: "photo_conflict", count: 1 }, { outcome: "rejected" });
        return err(c, 409, `${name} is already in the shared store with different bytes and is never replaced: use a new name for a different photo`);
      }
    } else log.info("catalogue.write", { action: "photo_uploaded", count: 1 }, { outcome: "ok" });
    return c.json({ ok: true, name, size: body.byteLength });
  });

  app.post("/triage/catalogue/seed", seed);
  app.post("/admin/catalogue/seed", seed);

  app.put("/admin/catalogue/places/:id", async (c) => {
    const id = c.req.param("id");
    if (!validId(id)) return err(c, 404, "Not found");
    const [p, bad] = await parse(c, CatalogPlaceInput);
    if (bad) return bad;
    const by = actor(c);
    const r = await c.env.DB.prepare(
      "UPDATE catalog_places SET kind=?2, name_en=?3, name_key=?4, name_local=?5, address_local=?6, lat=?7, lng=?8, locality=?9, country=?10, visit_minutes=?11, url=?12, updated_at=?13, updated_by_id=?14 WHERE id=?1",
    )
      .bind(id, p.kind, p.name_en, nameKey(p.name_en), p.name_local ?? null, p.address_local ?? null, p.lat, p.lng, p.locality ?? null, p.country ?? null, p.visit_minutes ?? null, p.url ?? null, new Date().toISOString(), by)
      .run();
    if (!(r.meta.changes ?? 0)) return err(c, 404, "Not found");
    log.info("catalogue.write", { action: "place_updated", count: 1 }, { outcome: "ok" });
    return c.json({ place: { id, ...p } });
  });

  app.delete("/admin/catalogue/places/:id", async (c) => {
    const id = c.req.param("id");
    if (!validId(id)) return err(c, 404, "Not found");
    const [, r] = await c.env.DB.batch([c.env.DB.prepare("DELETE FROM catalog_place_photos WHERE place_id=?").bind(id), c.env.DB.prepare("DELETE FROM catalog_places WHERE id=?").bind(id)]);
    if (!(r.meta.changes ?? 0)) return err(c, 404, "Not found");
    log.info("catalogue.write", { action: "place_deleted", count: 1 }, { outcome: "ok" });
    return c.json({ ok: true });
  });

  // A photo's permission record, corrected in place (the add route keeps a resolved record as it is). The operator only, like every photo write.
  app.put("/admin/catalogue/photos/:file", async (c) => {
    const file = c.req.param("file");
    if (!IMAGE_FILE.test(file)) return err(c, 404, "Not found");
    const refused = await photoWriter(c);
    if (refused) return refused;
    const [p, bad] = await parse(c, CatalogPhotoInput);
    if (bad) return bad;
    if (p.file !== file) return err(c, 400, "The record's file must be the file in the address");
    const ruled = await photoRuleRefusal(c, p);
    if (ruled) return ruled;
    const r = await c.env.DB.prepare(
      "UPDATE catalog_photos SET kind=?2, credit=?3, license=?4, source_url=?5, title=?6, creator=?7, license_url=?8, modifications=?9, permission=?10, evidence=?11, checked_on=?12 WHERE file=?1",
    )
      .bind(file, p.kind ?? null, p.credit ?? null, p.license ?? null, p.source_url ?? null, p.title ?? null, p.creator ?? null, p.license_url ?? null, p.modifications ?? null, p.permission, p.evidence ?? null, p.checked_on ?? null)
      .run();
    if (!(r.meta.changes ?? 0)) return err(c, 404, "Not found");
    log.info("catalogue.write", { action: "photo_updated", count: 1 }, { outcome: "ok" });
    return c.json({ photo: p });
  });

  app.delete("/admin/catalogue/places/:id/photos/:file", async (c) => {
    const id = c.req.param("id");
    if (!validId(id)) return err(c, 404, "Not found");
    const r = await c.env.DB.prepare("DELETE FROM catalog_place_photos WHERE place_id=? AND file=?").bind(id, c.req.param("file")).run();
    if (!(r.meta.changes ?? 0)) return err(c, 404, "Not found");
    log.info("catalogue.write", { action: "photo_removed", count: 1 }, { outcome: "ok" });
    return c.json({ ok: true });
  });
}
