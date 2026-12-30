/**
 * A trip's documents (roadmap F.1; the shapes, rules and route list are in src/shared/trip-documents.ts): PDFs an owner (or, before 2026-12-09, a traveler)
 * prepared for the travelers, one title per trip language and at most one file per language, each file replaced by a newer version.
 *
 * Every route is behind the membership gate (worker/auth.ts), which refuses a follower and a member of another trip before any of this
 * runs. Here: owners add, replace, edit, reorder and remove (owners only since 2026-12-09, docs/decisions.md; travelers read); a document for named people is neither listed nor
 * served to another traveler (owners see all, and whoever added one still sees it). Removing is soft: `removed_at` is set and its row
 * and files stay, as with resources.
 *
 * An upload is an operation (worker/idempotency.ts) with a staged object (worker/attachments.ts `stageObject`): the object's deletion
 * is queued before its bytes are stored, and the batch that stores its row takes the deletion back, so an upload that stops anywhere
 * leaves nothing the five-minute timer does not remove. A replacement queues the replaced object's deletion in that same batch.
 * A file's bytes are served at an address that carries its version, with an ETag per version. What a document says (its titles, the
 * file's name) is never logged.
 */
import { isLang, type Lang } from "../src/shared/languages";
import {
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPE,
  DocumentChangeSchema,
  DocumentOrderSchema,
  DocumentSeenSchema,
  DocumentTitleSchema,
  type DocumentAudience,
  type DocumentFile,
  type DocumentRefusal,
  type DocumentTopic,
  type DocumentsSeen,
  type TripDocument,
  canSeeDocument,
  documentEtag,
  documentFileUrl,
  looksLikePdf,
  missingTitles,
  readDocumentAddQuery,
} from "../src/shared/trip-documents";
import { tripSettings } from "../src/shared/trip-settings";
import { ensureRoster } from "./accounts";
import { stageObject } from "./attachments";
import { newId, now } from "./db";
import type { App, Ctx } from "./env";
import { hasFiles, tripFiles } from "./files";
import { BodyTooLarge, err, parse, readBody } from "./http";
import { commit, commitIfChanged, entityId, operation } from "./idempotency";
import { log } from "./log";
import { withinRateLimit } from "./ratelimit";
import { tripData } from "./trip-context";
import { fencedTripWrite } from "./trip-life";

const noStore = { "cache-control": "no-store" } as const;
/** Uploads a minute, per account: the same counter as tickets' and resources' (`<account>:uploads`). */
const UPLOADS_PER_MINUTE = 12;

type DocRow = { id: string; audience: "travelers" | "named"; audience_ids: string | null; topic: string | null; position: number; added_by_id: string; created_at: string; updated_at: string; change_note: string | null };
type FileRow = { document_id: string; lang: string; title: string; file_key: string | null; content_type: string | null; size: number | null; version: number; updated_at: string };
const DOC_COLS = "id, audience, audience_ids, topic, position, added_by_id, created_at, updated_at, change_note";
const FILE_COLS = "document_id, lang, title, file_key, content_type, size, version, updated_at";

const audienceOf = (r: Pick<DocRow, "audience" | "audience_ids">): DocumentAudience => {
  if (r.audience !== "named") return { kind: "travelers" };
  try {
    const ids = JSON.parse(r.audience_ids ?? "[]");
    return { kind: "named", ids: Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [] };
  } catch {
    return { kind: "named", ids: [] };
  }
};
const audienceCols = (a: DocumentAudience): [string, string | null] => (a.kind === "named" ? ["named", JSON.stringify(a.ids)] : ["travelers", null]);

/** Languages in the trip's order first, then any the trip no longer offers (their titles are kept, not hidden). */
function langOrder(): (l: string) => number {
  const langs = tripSettings().languages as readonly string[];
  return (l) => (langs.includes(l) ? langs.indexOf(l) : langs.length);
}

function fileOut(docId: string, f: FileRow): DocumentFile | null {
  if (!f.file_key || f.size === null || !isLang(f.lang)) return null;
  return { contentType: DOCUMENT_TYPE, size: f.size, version: f.version, updatedAt: f.updated_at, url: documentFileUrl(docId, f.lang, f.version) };
}

function docOut(d: DocRow, files: FileRow[]): TripDocument {
  const order = langOrder();
  const mine = files.filter((f) => f.document_id === d.id && isLang(f.lang)).sort((a, b) => order(a.lang) - order(b.lang));
  const updatedAt = mine.reduce((latest, f) => (f.updated_at > latest ? f.updated_at : latest), d.updated_at);
  return {
    id: d.id,
    languages: mine.map((f) => ({ lang: f.lang as Lang, title: f.title, file: fileOut(d.id, f) })),
    audience: audienceOf(d),
    topic: (d.topic as DocumentTopic) ?? null,
    position: d.position,
    addedBy: d.added_by_id,
    createdAt: d.created_at,
    updatedAt,
    ...(d.change_note ? { changeNote: d.change_note } : {}),
  };
}

/** Who is reading: their account id, and whether they own the trip (owners see every document). */
const readerOf = (c: Ctx) => ({ id: c.get("userId") as string, owner: c.get("tripRole") === "owner" });

/** Every listed document this reader may see, in the order set. */
export async function listDocuments(db: D1Database, reader: { id: string; owner: boolean }): Promise<TripDocument[]> {
  const [docs, files] = await Promise.all([
    db.prepare(`SELECT ${DOC_COLS} FROM documents WHERE removed_at IS NULL ORDER BY position, created_at, id`).all<DocRow>(),
    db.prepare(`SELECT ${FILE_COLS} FROM document_files WHERE document_id IN (SELECT id FROM documents WHERE removed_at IS NULL)`).all<FileRow>(),
  ]);
  return docs.results.map((d) => docOut(d, files.results)).filter((d) => canSeeDocument(d, reader));
}

// ---------- what a person has seen (issue 85) ----------
// Kept in the trip's `user_seen` (one row per person and thing seen, migration 0038): `documents` holds the marker of their last visit
// to the list, and `document:<id>:<lang>` the `updated_at` of the file they last opened, which names its version.
const SEEN_VISIT = "documents";
const seenFileKey = (id: string, lang: string) => `document:${id}:${lang}`;
const SEEN_UPSERT =
  "INSERT INTO user_seen (user_id,what,seen_at) VALUES (?,?,?) ON CONFLICT(user_id,what) DO UPDATE SET seen_at=excluded.seen_at WHERE excluded.seen_at > user_seen.seen_at";

/** This person's marks for the documents they are listed: never a mark about a document they cannot see, or one that was removed. */
export async function documentsSeen(db: D1Database, userId: string, docs: readonly TripDocument[]): Promise<DocumentsSeen> {
  const rows = (await db.prepare("SELECT what, seen_at FROM user_seen WHERE user_id=? AND (what=? OR what LIKE 'document:%')").bind(userId, SEEN_VISIT).all<{ what: string; seen_at: string }>()).results;
  const at = new Map(rows.map((r) => [r.what, r.seen_at]));
  const seen: DocumentsSeen = { visit: at.get(SEEN_VISIT) ?? null, opened: {} };
  for (const d of docs)
    for (const l of d.languages) {
      const opened = at.get(seenFileKey(d.id, l.lang));
      if (opened) seen.opened[d.id] = { ...seen.opened[d.id], [l.lang]: opened };
    }
  return seen;
}

/** One listed document and its file rows, or null when it is removed, unknown, or not for this reader (the same answer: 404). */
async function visibleDocument(c: Ctx, id: string): Promise<{ row: DocRow; files: FileRow[]; doc: TripDocument } | null> {
  const db = tripData();
  const row = await db.prepare(`SELECT ${DOC_COLS} FROM documents WHERE id=? AND removed_at IS NULL`).bind(id).first<DocRow>();
  if (!row) return null;
  const files = (await db.prepare(`SELECT ${FILE_COLS} FROM document_files WHERE document_id=?`).bind(id).all<FileRow>()).results;
  const doc = docOut(row, files);
  return canSeeDocument(doc, readerOf(c)) ? { row, files, doc } : null;
}

// ---------- refusals ----------
const refusalWords: Record<DocumentRefusal, string> = {
  type: "Only PDF files can be added",
  not_pdf: "This file is not a PDF",
  empty: "The file is empty",
  too_large: "Files can be up to 15 MB",
  length: "Content-Length does not match the file",
  lang: "The file's language must be one of the trip's languages",
  titles: "A title is needed for each of the trip's languages, 1 to 80 characters",
  query: "The upload's details are not valid",
  audience: "A document can be for travelers on this trip only",
};
function refuse(c: Ctx, code: DocumentRefusal, detail?: string): Response {
  log.info("trip.document_refused", { reason: code });
  const status = code === "too_large" ? 413 : 400;
  return c.json({ error: detail ? `${refusalWords[code]} (${detail})` : refusalWords[code], code }, status, noStore);
}

/** Read and check a raw PDF upload: its declared type and length, at most DOCUMENT_MAX_BYTES of body, and its first bytes. */
async function readPdf(req: Request): Promise<Uint8Array | DocumentRefusal> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== DOCUMENT_TYPE) return "type";
  const lengthHeader = req.headers.get("content-length");
  const declared = lengthHeader === null ? undefined : Number(lengthHeader);
  if (declared !== undefined && (!Number.isSafeInteger(declared) || declared < 0)) return "length";
  if (declared !== undefined && declared > DOCUMENT_MAX_BYTES) return "too_large";
  let bytes: Uint8Array;
  try {
    bytes = await readBody(req, DOCUMENT_MAX_BYTES);
  } catch (e) {
    if (e instanceof BodyTooLarge) return "too_large";
    throw e;
  }
  if (!bytes.byteLength) return "empty";
  if (declared !== undefined && declared !== bytes.byteLength) return "length";
  return looksLikePdf(bytes) ? bytes : "not_pdf";
}

/** The trip's languages a set of titles names that the trip does not offer. */
const foreignLangs = (titles: Partial<Record<string, string>>): string[] => {
  const langs = tripSettings().languages as readonly string[];
  return Object.keys(titles).filter((l) => !langs.includes(l));
};

/** Named readers must be current owners or travelers of this trip (never a follower, never someone who left). */
async function audienceProblem(c: Ctx, a: DocumentAudience): Promise<boolean> {
  if (a.kind !== "named") return false;
  const roster = await ensureRoster(c.env);
  return a.ids.some((id) => {
    const m = roster.byUser.get(id);
    return !m || m.role === "follower";
  });
}

async function uploadAllowed(c: Ctx): Promise<Response | null> {
  if (!hasFiles(c.env)) return c.json({ error: "File storage isn't set up yet" }, 503);
  if (!(await withinRateLimit(c.env.DB, `${c.get("userId")}:uploads`, UPLOADS_PER_MINUTE))) {
    c.header("Retry-After", "60");
    return err(c, 429, "Too many uploads; try again in a minute");
  }
  return null;
}

const toBuffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
/** The object key of one attempt at storing a version: no other attempt uses it, and it carries nothing a person typed. */
const fileKey = (docId: string, lang: Lang, version: number) => `documents/${docId}/${lang}-v${version}-${newId("a")}.pdf`;

/** The bytes of one version of one language's file, `inline`, `nosniff`, with that version's ETag. */
async function serveFile(c: Ctx): Promise<Response> {
  const lang = c.req.param("lang") ?? "";
  const version = Number(c.req.param("version"));
  if (!isLang(lang) || !Number.isSafeInteger(version) || version < 1 || !hasFiles(c.env)) return err(c, 404, "Not found");
  const found = await visibleDocument(c, c.req.param("id") ?? "");
  const row = found?.files.find((f) => f.lang === lang);
  // Only the current version is served: a replaced one's object is on its way out (its deletion is queued).
  if (!found || !row?.file_key || row.version !== version) return err(c, 404, "Not found");
  const etag = documentEtag(found.row.id, lang, version);
  // Kept by the browser, private, but asked again each time (with this ETag): membership and audience are checked on every read, so a
  // person taken off the trip or the document is not served it from the HTTP cache. The app's offline copy is its own (roadmap F.6).
  const cache = { etag, "cache-control": "private, no-cache", "x-content-type-options": "nosniff" };
  const match = c.req.header("if-none-match");
  if (match && match.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers: cache });
  const obj = await tripFiles(c.env).get(row.file_key);
  if (!obj) return err(c, 404, "Not found");
  const name = `${row.title}.pdf`;
  return new Response(obj.body, {
    headers: {
      ...cache,
      "content-type": DOCUMENT_TYPE,
      "content-length": String(obj.size),
      "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
      "content-security-policy": "sandbox",
    },
  });
}

/** Adding a document, replacing a file and changing a title, an audience or a topic are an owner's (decided 2026-12-09). */
const OWNERS_ONLY = "Only an owner can add or change a document";

export function registerDocumentRoutes(app: App) {
  app.get("/trip/documents", async (c) => {
    const documents = await listDocuments(tripData(), readerOf(c));
    return c.json({ documents, seen: await documentsSeen(tripData(), c.get("userId") as string, documents) }, 200, noStore);
  });

  // What this person has seen: a visit to the list, files opened, or both (issue 85). A mark only moves forward, so a repeat or an
  // answer that arrives late changes nothing; a file's mark is never later than the file listed now, and one about a document this
  // person is not listed is left out without a word. Never a follower: they have no documents.
  app.put("/trip/documents/seen", async (c) => {
    if (c.get("role") === "family") return err(c, 403, "Documents are for the travelers");
    const [body, bad] = await parse(c, DocumentSeenSchema);
    if (bad) return bad;
    const db = tripData();
    const userId = c.get("userId") as string;
    const documents = await listDocuments(db, readerOf(c));
    const statements: D1PreparedStatement[] = [];
    if (body.visit) {
      const t = now();
      statements.push(db.prepare(SEEN_UPSERT).bind(userId, SEEN_VISIT, body.visit > t ? t : body.visit));
    }
    for (const o of body.opened ?? []) {
      const file = documents.find((d) => d.id === o.id)?.languages.find((l) => l.lang === o.lang)?.file;
      if (file) statements.push(db.prepare(SEEN_UPSERT).bind(userId, seenFileKey(o.id, o.lang), o.at > file.updatedAt ? file.updatedAt : o.at));
    }
    if (statements.length) await db.batch(statements);
    return c.json({ seen: await documentsSeen(db, userId, documents) }, 200, noStore);
  });

  // A new document with its first file. The details are in the query (src/shared/trip-documents.ts `documentAddQuery`), so they are
  // part of the operation's fingerprint; the body is the PDF.
  app.post("/trip/documents", operation({ maxBytes: DOCUMENT_MAX_BYTES, tooLarge: refusalWords.too_large }), async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNERS_ONLY);
    const blocked = await uploadAllowed(c);
    if (blocked) return blocked;
    const q = readDocumentAddQuery(new URL(c.req.url).searchParams);
    if (!q.ok) return refuse(c, "query", q.error);
    const add = q.add;
    const langs = tripSettings().languages;
    if (!langs.includes(add.lang)) return refuse(c, "lang");
    if (foreignLangs(add.titles).length || missingTitles(add.titles, langs).length) return refuse(c, "titles");
    if (await audienceProblem(c, add.audience)) return refuse(c, "audience");
    const file = await readPdf(c.req.raw);
    if (typeof file === "string") return refuse(c, file);
    const by = c.get("userId");
    // The body may have taken minutes: the trip is asked again, fresh, before the write and after it (Q.17, worker/trip-life.ts).
    return fencedTripWrite(c, async () => {
      const db = tripData();
      const id = entityId(c, "doc");
      const at = now();
      const last = await db.prepare("SELECT MAX(position) AS p FROM documents WHERE removed_at IS NULL").first<{ p: number | null }>();
      const position = (last?.p ?? -1) + 1;
      const key = fileKey(id, add.lang, 1);
      const staged = await stageObject(db, tripFiles(c.env), key, id, toBuffer(file), DOCUMENT_TYPE);
      const [audience, audienceIds] = audienceCols(add.audience);
      const docRow: DocRow = { id, audience: audience as DocRow["audience"], audience_ids: audienceIds, topic: add.topic, position, added_by_id: by, created_at: at, updated_at: at, change_note: null };
      const files: FileRow[] = langs.map((l) => ({
        document_id: id,
        lang: l,
        title: add.titles[l] as string,
        ...(l === add.lang ? { file_key: key, content_type: DOCUMENT_TYPE, size: file.byteLength, version: 1 } : { file_key: null, content_type: null, size: null, version: 0 }),
        updated_at: at,
      }));
      const statements = [
        db.prepare("INSERT INTO documents (id,audience,audience_ids,topic,position,added_by_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(id, audience, audienceIds, add.topic, position, by, at, at),
        ...files.map((f) =>
          db
            .prepare("INSERT INTO document_files (document_id,lang,title,file_key,content_type,size,version,updated_at,updated_by_id) VALUES (?,?,?,?,?,?,?,?,?)")
            .bind(id, f.lang, f.title, f.file_key, f.content_type, f.size, f.version, at, by),
        ),
        staged.keep,
      ];
      const done = await commit(c, statements, { status: 201, body: docOut(docRow, files), headers: noStore }, { discard: staged.discard });
      if (done.kind === "stored") log.info("trip.document_added", { lang: add.lang, languages: files.length, audience: add.audience.kind });
      return done.response;
    });
  });

  // The order an owner set: every listed document, once.
  app.put("/trip/documents/order", operation(), async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can change the order of the documents");
    const [body, bad] = await parse(c, DocumentOrderSchema);
    if (bad) return bad;
    const db = tripData();
    const listed = (await db.prepare("SELECT id FROM documents WHERE removed_at IS NULL").all<{ id: string }>()).results.map((r) => r.id);
    if (listed.length !== body.ids.length || !listed.every((id) => body.ids.includes(id))) return err(c, 409, "The documents changed meanwhile; reload them and try again");
    const statements = body.ids.map((id, i) => db.prepare("UPDATE documents SET position=? WHERE id=? AND removed_at IS NULL").bind(i, id));
    const done = await commit(c, statements, { status: 200, body: { ids: body.ids }, headers: noStore });
    if (done.kind === "stored") log.info("trip.documents_reordered", { count: body.ids.length });
    return done.response;
  });

  // Add or replace one language's file: the version goes up and the replaced object's deletion is queued in the same batch.
  // `title` (optional, required for a language's first title) sets that language's title at the same time.
  // A stored file clears the document's "what changed" line (R.11); a PATCH afterwards sets the new one.
  app.put("/trip/documents/:id/files/:lang", operation({ maxBytes: DOCUMENT_MAX_BYTES, tooLarge: refusalWords.too_large }), async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNERS_ONLY);
    const blocked = await uploadAllowed(c);
    if (blocked) return blocked;
    const lang = c.req.param("lang");
    if (!isLang(lang) || !tripSettings().languages.includes(lang)) return refuse(c, "lang");
    const rawTitle = c.req.query("title");
    const title = rawTitle === undefined ? undefined : DocumentTitleSchema.safeParse(rawTitle);
    if (title && !title.success) return refuse(c, "titles");
    const found = await visibleDocument(c, c.req.param("id"));
    if (!found) return err(c, 404, "Not found");
    const before = found.files.find((f) => f.lang === lang);
    if (!before && !title) return refuse(c, "titles", "this language has no title yet");
    const file = await readPdf(c.req.raw);
    if (typeof file === "string") return refuse(c, file);
    const by = c.get("userId");
    const id = found.row.id;
    return fencedTripWrite(c, async () => {
      const db = tripData();
      const at = now();
      const version = (before?.version ?? 0) + 1;
      const key = fileKey(id, lang, version);
      const staged = await stageObject(db, tripFiles(c.env), key, id, toBuffer(file), DOCUMENT_TYPE);
      const newTitle = title?.data ?? before?.title ?? "";
      const listed = "EXISTS (SELECT 1 FROM documents WHERE id=? AND removed_at IS NULL)";
      // Each statement after the first holds only if the new object is the one now named, so a replacement that lost a race to another
      // (the version it read has moved on) stores nothing: its last statement changes nothing and the route answers 409.
      const isNamed = "EXISTS (SELECT 1 FROM document_files WHERE document_id=? AND lang=? AND file_key=?)";
      const statements = [
        before
          ? db
              .prepare(`UPDATE document_files SET title=?, file_key=?, content_type=?, size=?, version=?, updated_at=?, updated_by_id=? WHERE document_id=? AND lang=? AND version=? AND ${listed}`)
              .bind(newTitle, key, DOCUMENT_TYPE, file.byteLength, version, at, by, id, lang, before.version, id)
          : db
              .prepare(`INSERT OR IGNORE INTO document_files (document_id,lang,title,file_key,content_type,size,version,updated_at,updated_by_id) SELECT ?,?,?,?,?,?,?,?,? WHERE ${listed}`)
              .bind(id, lang, newTitle, key, DOCUMENT_TYPE, file.byteLength, version, at, by, id),
        ...(before?.file_key
          ? [
              db
                .prepare(`INSERT INTO pending_r2_deletions (r2_key,attachment_id,created_at,last_error,not_before) SELECT ?,?,?,NULL,NULL WHERE ${isNamed} ON CONFLICT(r2_key) DO NOTHING`)
                .bind(before.file_key, id, at, id, lang, key),
            ]
          : []),
        db.prepare(`UPDATE documents SET updated_at=?, change_note=NULL WHERE id=? AND ${isNamed}`).bind(at, id, id, lang, key),
        // Last: takes the new object's deletion back. It changes a row only when the new file is the one named.
        db.prepare(`DELETE FROM pending_r2_deletions WHERE r2_key=? AND ${isNamed}`).bind(key, id, lang, key),
      ];
      const files: FileRow[] = [
        ...found.files.filter((f) => f.lang !== lang),
        { document_id: id, lang, title: newTitle, file_key: key, content_type: DOCUMENT_TYPE, size: file.byteLength, version, updated_at: at },
      ];
      const answer = docOut({ ...found.row, updated_at: at, change_note: null }, files);
      const done = await commitIfChanged(c, statements, { status: 200, body: answer, headers: noStore }, { discard: staged.discard });
      if (done.kind === "unchanged") return err(c, 409, "The document changed meanwhile; reload it and try again");
      if (done.kind === "stored") log.info("trip.document_file_stored", { lang, version });
      return done.response;
    });
  });

  // Titles (merged by language), who it is for, its topic, and what a replaced file changed.
  app.patch("/trip/documents/:id", operation(), async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, OWNERS_ONLY);
    const [change, bad] = await parse(c, DocumentChangeSchema);
    if (bad) return bad;
    const found = await visibleDocument(c, c.req.param("id"));
    if (!found) return err(c, 404, "Not found");
    const titles = change.titles ?? {};
    if (foreignLangs(titles).length) return refuse(c, "titles");
    if (change.audience && (await audienceProblem(c, change.audience))) return refuse(c, "audience");
    const db = tripData();
    const at = now();
    const by = c.get("userId");
    const id = found.row.id;
    const [aKind, aIds] = change.audience ? audienceCols(change.audience) : [found.row.audience, found.row.audience_ids];
    const topic = change.topic === undefined ? found.row.topic : change.topic;
    const titleLangs = Object.keys(titles) as Lang[];
    const noteOnly = change.changeNote !== undefined && !change.audience && change.topic === undefined && !titleLangs.length;
    const updatedAt = noteOnly ? found.row.updated_at : at;
    const changeNote = change.changeNote === undefined ? found.row.change_note : change.changeNote || null;
    // The response and receipt describe this snapshot after the edit. Guard the whole batch so a stale patch
    // cannot undo another change or store an answer that omits it, even if both edits have the same timestamp.
    const fileSnapshot = found.files.map((f) => [f.lang, f.title, f.file_key, f.size, f.version, f.updated_at]);
    const statements = [
      db
        .prepare(
          `UPDATE documents SET audience=?, audience_ids=?, topic=?, updated_at=?, change_note=?
           WHERE id=? AND removed_at IS NULL AND audience=? AND audience_ids IS ? AND topic IS ? AND position=? AND updated_at=?
             AND (SELECT COUNT(*) FROM document_files WHERE document_id=documents.id)=?
             AND NOT EXISTS (
               SELECT lang,title,file_key,size,version,updated_at FROM document_files WHERE document_id=documents.id
               EXCEPT SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5 FROM json_each(?)
             )`,
        )
        .bind(aKind, aIds, topic, updatedAt, changeNote, id, found.row.audience, found.row.audience_ids, found.row.topic, found.row.position, found.row.updated_at, fileSnapshot.length, JSON.stringify(fileSnapshot)),
      // Only upsert titles if the guarded update matched. A new language row has no file (version 0).
      ...(titleLangs.length
        ? [
            db
              .prepare(
                `INSERT INTO document_files (document_id,lang,title,version,updated_at,updated_by_id)
                 SELECT ?,key,value,0,?,? FROM json_each(?) WHERE changes() > 0
                 ON CONFLICT(document_id,lang) DO UPDATE SET title=excluded.title`,
              )
              .bind(id, at, by, JSON.stringify(titles)),
          ]
        : []),
    ];
    const files: FileRow[] = found.files.map((f) => (titles[f.lang as Lang] ? { ...f, title: titles[f.lang as Lang] as string } : f));
    for (const l of titleLangs) {
      if (!files.some((f) => f.lang === l)) files.push({ document_id: id, lang: l, title: titles[l] as string, file_key: null, content_type: null, size: null, version: 0, updated_at: at });
    }
    const answer = docOut({ ...found.row, audience: aKind as DocRow["audience"], audience_ids: aIds, topic, updated_at: updatedAt, change_note: changeNote }, files);
    const done = await commitIfChanged(c, statements, { status: 200, body: answer, headers: noStore });
    if (done.kind === "unchanged") {
      if (!(await visibleDocument(c, id))) return err(c, 404, "Not found");
      return err(c, 409, "The document changed meanwhile; reload it and try again");
    }
    if (done.kind === "stored") log.info("trip.document_changed", { languages: titleLangs.length, audience: change.audience !== undefined, topic: change.topic !== undefined });
    return done.response;
  });

  // Soft: the row and its files stay; nothing lists or serves it any more.
  app.delete("/trip/documents/:id", operation(), async (c) => {
    if (c.get("tripRole") !== "owner") return err(c, 403, "Only an owner can remove a document");
    const stmt = tripData().prepare("UPDATE documents SET removed_at=? WHERE id=? AND removed_at IS NULL").bind(now(), c.req.param("id"));
    const done = await commitIfChanged(c, [stmt], { status: 200, body: { ok: true }, headers: noStore });
    if (done.kind === "unchanged") return err(c, 404, "Not found");
    if (done.kind === "stored") log.info("trip.document_removed", {});
    return done.response;
  });

  app.get("/trip/documents/:id/files/:lang/v/:version", serveFile);
}
