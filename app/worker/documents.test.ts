/**
 * A trip's documents (roadmap F.1, worker/documents.ts): who may list, add, replace, change, order, remove and read them; the PDF-only
 * rule (declared type AND first bytes), the titles per trip language, named audiences, versions and their addresses, and staged uploads.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setLogSink } from "../src/shared/log-core";
import { documentAddQuery, documentEtag, type DocumentAdd } from "../src/shared/trip-documents";
import { FIXTURE_TRIP, createHarness, type Harness } from "./test-harness";

let h: Harness;
const ALEX = "alex@example.com"; // owner
const BLAIR = "blair@example.com"; // traveler
const CASEY = "casey@example.com"; // traveler
const MUM = "mum@example.com"; // follower
const OUTSIDER = "outsider@example.com"; // a member of another trip only

const PDF = (text = "a guide") => new TextEncoder().encode(`%PDF-1.7\n% ${text}\n%%EOF\n`);
const TITLES = { en: "Packing guide", "es-MX": "Guía de equipaje" };
const key = (k: string) => ({ "x-idempotency-key": k });

beforeAll(async () => {
  // Two languages, so a title is required in each.
  h = await createHarness({ settings: { languages: ["en", "es-MX"] } });
  await h.addTrip("other", "other.test", { ...(await h.call("GET", "/api/trip/settings", undefined, { as: ALEX })).json, name: "Other Trip" }, undefined, { members: false });
}, 60_000);
afterAll(async () => {
  await h?.dispose();
});
beforeEach(async () => {
  await h.reset();
  const left = (await h.files.list({ prefix: "trips/" })).objects.map((o) => o.key);
  if (left.length) await h.files.delete(left);
  // The outsider belongs to the other trip, and only to it.
  await h.db.prepare("INSERT INTO trip_members (trip_id,user_id,role,display_name,created_at) VALUES ('other','seed-outsider','traveler','Outsider','t')").run();
});

const add = (doc: Partial<DocumentAdd> = {}, as = ALEX, body: Uint8Array | string = PDF(), headers: Record<string, string> = {}) =>
  h.call("POST", `/api/trip/documents?${documentAddQuery({ lang: "en", titles: TITLES, ...doc })}`, undefined, { as, raw: body, headers: { "content-type": "application/pdf", ...headers } });
const replace = (id: string, lang: string, as = ALEX, body: Uint8Array | string = PDF("v2"), query = "", headers: Record<string, string> = {}) =>
  h.call("PUT", `/api/trip/documents/${id}/files/${lang}${query}`, undefined, { as, raw: body, headers: { "content-type": "application/pdf", ...headers } });
const list = async (as: string) => (await h.call("GET", "/api/trip/documents", undefined, { as })).json.documents as { id: string; languages: { lang: string; title: string; file: { url: string; version: number } | null }[] }[];
const get = (url: string, as: string, headers: Record<string, string> = {}) => h.call("GET", url, undefined, { as, headers });
const objects = async () => (await h.files.list({ prefix: `trips/${FIXTURE_TRIP.id}/documents/` })).objects.map((o) => o.key);
const count = async (sql: string) => Number((await h.tripDb.prepare(sql).first<{ n: number }>())?.n ?? 0);

describe("/api/trip/documents/seen: a person's marks, kept for the person (issue 85)", () => {
  const seenOf = async (as: string) => (await h.call("GET", "/api/trip/documents", undefined, { as })).json.seen as { visit: string | null; opened: Record<string, Record<string, string>> };
  const mark = (body: unknown, as = CASEY) => h.call("PUT", "/api/trip/documents/seen", body, { as });
  const fileAt = async (id: string, lang = "en") => (await list(ALEX)).find((d) => d.id === id)!.languages.find((l) => l.lang === lang)!.file! as { url: string; version: number; updatedAt: string };

  it("starts empty, records a visit and an opened file, and gives them back with the list on any device", async () => {
    const id = (await add()).json.id as string;
    expect(await seenOf(CASEY)).toEqual({ visit: null, opened: {} });
    const v1 = (await fileAt(id)).updatedAt;
    const done = await mark({ visit: "2020-01-01T00:00:00.000Z", opened: [{ id, lang: "en", at: v1 }] });
    expect(done.status, done.text).toBe(200);
    expect(done.json.seen).toEqual({ visit: "2020-01-01T00:00:00.000Z", opened: { [id]: { en: v1 } } });
    expect(await seenOf(CASEY)).toEqual(done.json.seen);
    // Each person's own: nobody else's list carries them.
    expect(await seenOf(ALEX)).toEqual({ visit: null, opened: {} });
    // The row names the person by account id.
    expect(await count(`SELECT COUNT(*) AS n FROM user_seen WHERE user_id='${h.id("Casey")}' AND what IN ('documents','document:${id}:en')`)).toBe(2);
  });

  it("a mark only moves forward, and a file's mark is never later than the file listed now", async () => {
    const id = (await add()).json.id as string;
    const v1 = (await fileAt(id)).updatedAt;
    await mark({ visit: "2021-01-01T00:00:00.000Z", opened: [{ id, lang: "en", at: v1 }] });
    await mark({ visit: "2020-01-01T00:00:00.000Z", opened: [{ id, lang: "en", at: "2020-01-01T00:00:00.000Z" }] });
    expect(await seenOf(CASEY)).toEqual({ visit: "2021-01-01T00:00:00.000Z", opened: { [id]: { en: v1 } } });
    // A time from the future is the file's own time, and a visit from the future is now.
    await mark({ visit: "2999-01-01T00:00:00.000Z", opened: [{ id, lang: "en", at: "2999-01-01T00:00:00.000Z" }] });
    const seen = await seenOf(CASEY);
    expect(seen.opened[id].en).toBe(v1);
    expect(seen.visit! < "2999").toBe(true);
    // Replaced: the mark stays at the version that was opened, so the list still shows it as older than the file.
    expect((await replace(id, "en")).status).toBe(200);
    const v2 = (await fileAt(id)).updatedAt;
    expect((await seenOf(CASEY)).opened[id].en).toBe(v1);
    expect(v2 >= v1).toBe(true);
  });

  it("leaves out a document the person is not listed, a language with no file and a removed document; refuses a follower and a bad body", async () => {
    const hidden = (await add({ audience: { kind: "named", ids: [h.id("Blair")] } })).json.id as string;
    const open = (await add({ titles: { en: "Second", "es-MX": "Segundo" } })).json.id as string;
    const at = "2026-12-25T00:00:00.000Z";
    const done = await mark({ opened: [{ id: hidden, lang: "en", at }, { id: open, lang: "es-MX", at }, { id: "no-such", lang: "en", at }] });
    expect(done.status, done.text).toBe(200);
    expect(done.json.seen).toEqual({ visit: null, opened: {} });
    expect(await count("SELECT COUNT(*) AS n FROM user_seen WHERE what LIKE 'document:%'")).toBe(0);
    // Opened, then removed: the mark is no longer listed.
    await mark({ opened: [{ id: open, lang: "en", at }] });
    expect(Object.keys((await seenOf(CASEY)).opened)).toEqual([open]);
    expect((await h.call("DELETE", `/api/trip/documents/${open}`, {}, { as: ALEX })).status).toBe(200);
    expect((await seenOf(CASEY)).opened).toEqual({});
    expect((await mark({ visit: at }, MUM)).status).toBe(403);
    expect((await mark({ visit: at }, OUTSIDER)).status).toBe(403);
    expect((await mark({})).status).toBe(400);
    expect((await mark({ visit: "yesterday" })).status).toBe(400);
    expect((await mark({ opened: [{ id: open, lang: "xx", at }] })).status).toBe(400);
  });
});

describe("/api/trip/documents", () => {
  it("an owner adds a document with a title per language and its first file; it is listed and its bytes are served inline, per version", async () => {
    const made = await add({ topic: "packing" });
    expect(made.status, made.text).toBe(201);
    const doc = made.json;
    expect(doc).toMatchObject({ audience: { kind: "travelers" }, topic: "packing", position: 0, addedBy: h.id("Alex") });
    expect(doc.languages).toEqual([
      { lang: "en", title: "Packing guide", file: { contentType: "application/pdf", size: PDF().byteLength, version: 1, updatedAt: expect.any(String), url: `/api/trip/documents/${doc.id}/files/en/v/1` } },
      { lang: "es-MX", title: "Guía de equipaje", file: null },
    ]);
    expect((await list(ALEX)).map((d) => d.id)).toEqual([doc.id]);
    expect((await list(CASEY)).map((d) => d.id)).toEqual([doc.id]);

    // The stored row holds account ids and a logical key that names nothing a person typed.
    const row = await h.tripDb.prepare("SELECT file_key, version, updated_by_id FROM document_files WHERE lang='en'").first<{ file_key: string; version: number; updated_by_id: string }>();
    expect(row).toEqual({ file_key: expect.stringMatching(new RegExp(`^documents/${doc.id}/en-v1-a-[a-z0-9]+\\.pdf$`)), version: 1, updated_by_id: h.id("Alex") });

    const got = await get(doc.languages[0].file.url, CASEY);
    expect(got.status).toBe(200);
    expect(got.text).toBe(new TextDecoder().decode(PDF()));
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(got.headers.get("content-disposition")).toMatch(/^inline; filename\*=UTF-8''Packing%20guide\.pdf$/);
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("etag")).toBe(documentEtag(doc.id, "en", 1));
    expect(got.headers.get("cache-control")).toBe("private, no-cache");
    // The same version again, with its ETag: no bytes.
    const again = await get(doc.languages[0].file.url, CASEY, { "if-none-match": documentEtag(doc.id, "en", 1) });
    expect(again.status).toBe(304);
    expect(again.text).toBe("");
    // Another version, another language, another document: nothing.
    expect((await get(`/api/trip/documents/${doc.id}/files/en/v/2`, CASEY)).status).toBe(404);
    expect((await get(`/api/trip/documents/${doc.id}/files/es-MX/v/1`, CASEY)).status).toBe(404);
    expect((await get(`/api/trip/documents/doc-nothing/files/en/v/1`, CASEY)).status).toBe(404);
  });

  it("a follower is refused every route, and so is a member of another trip", async () => {
    const doc = (await add()).json;
    const url = doc.languages[0].file.url;
    for (const as of [MUM, OUTSIDER]) {
      const tries = [
        await h.call("GET", "/api/trip/documents", undefined, { as }),
        await add({}, as),
        await replace(doc.id, "en", as),
        await h.call("PATCH", `/api/trip/documents/${doc.id}`, { topic: null }, { as }),
        await h.call("PUT", "/api/trip/documents/order", { ids: [doc.id] }, { as }),
        await h.call("DELETE", `/api/trip/documents/${doc.id}`, undefined, { as }),
        await get(url, as),
      ];
      expect(tries.map((r) => r.status), as).toEqual([403, 403, 403, 403, 403, 403, 403]);
    }
    expect(await count("SELECT COUNT(*) AS n FROM documents")).toBe(1);
    expect(await objects()).toHaveLength(1);
    // The outsider is a member of the other trip: there, the route answers (and lists nothing of this trip's).
    const there = await h.call("GET", "/api/trip/documents", undefined, { as: OUTSIDER, host: "other.test" });
    expect(there.status).toBe(200);
    expect(there.json.documents).toEqual([]);
  });

  it("a traveler is refused adding a document, replacing a file and changing one: owners only (decided 2026-12-09); they still read", async () => {
    const refused = await add({}, BLAIR);
    expect(refused.status, refused.text).toBe(403);
    expect(await count("SELECT COUNT(*) AS n FROM documents")).toBe(0);
    expect(await objects()).toEqual([]);
    const doc = (await add()).json;
    expect((await replace(doc.id, "en", CASEY)).status).toBe(403);
    expect((await replace(doc.id, "es-MX", CASEY, PDF("es"), "?title=x")).status).toBe(403);
    expect((await h.call("PATCH", `/api/trip/documents/${doc.id}`, { topic: "packing" }, { as: BLAIR })).status).toBe(403);
    const mine = (await list(BLAIR))[0];
    expect(mine).toMatchObject({ id: doc.id, topic: null });
    expect(mine.languages[0].file?.version).toBe(1);
    expect((await get(mine.languages[0].file!.url, BLAIR)).status).toBe(200);
    expect(await objects()).toHaveLength(1);
  });

  it("a document for named people is neither listed nor served to another traveler; owners see all; whoever added it still sees it", async () => {
    const forCasey = (await add({ audience: { kind: "named", ids: [h.id("Casey")] } }, ALEX)).json;
    // One Blair added for Casey alone, from when travelers could add (before 2026-12-02): Blair still sees what they added.
    const blairsForCasey = (await add({ audience: { kind: "named", ids: [h.id("Casey")] }, titles: { en: "Second", "es-MX": "Segundo" } }, ALEX)).json;
    await h.tripDb.prepare("UPDATE documents SET added_by_id=? WHERE id=?").bind(h.id("Blair"), blairsForCasey.id).run();
    expect(forCasey.audience).toEqual({ kind: "named", ids: [h.id("Casey")] });

    expect((await list(CASEY)).map((d) => d.id)).toEqual([forCasey.id, blairsForCasey.id]);
    expect((await list(ALEX)).map((d) => d.id)).toEqual([forCasey.id, blairsForCasey.id]);
    expect((await list(BLAIR)).map((d) => d.id)).toEqual([blairsForCasey.id]);

    const url = forCasey.languages[0].file.url;
    expect((await get(url, CASEY)).status).toBe(200);
    expect((await get(url, ALEX)).status).toBe(200);
    const hidden = await get(url, BLAIR);
    expect(hidden.status).toBe(404);
    expect(hidden.text).not.toContain("Packing");
    // Nor can the other traveler change or replace it.
    expect((await h.call("PATCH", `/api/trip/documents/${forCasey.id}`, { topic: "money" }, { as: BLAIR })).status).toBe(403);
    expect((await replace(forCasey.id, "en", BLAIR)).status).toBe(403);
    // A follower or a stranger cannot be named.
    expect((await add({ audience: { kind: "named", ids: [h.id("Mum")] } }, ALEX)).json).toMatchObject({ code: "audience" });
    expect((await add({ audience: { kind: "named", ids: ["seed-outsider"] } }, ALEX)).json).toMatchObject({ code: "audience" });
  });

  it("refuses a non-PDF sent as a PDF, another type, a missing or long title, a language the trip does not have, and over 15 MB; nothing is stored", async () => {
    const notPdf = await add({}, ALEX, "<html><script>alert(1)</script></html>");
    expect(notPdf.status).toBe(400);
    expect(notPdf.json).toMatchObject({ code: "not_pdf" });
    expect((await add({}, ALEX, PDF(), { "content-type": "text/plain" })).json).toMatchObject({ code: "type" });
    expect((await add({}, ALEX, "")).json).toMatchObject({ code: "empty" });
    expect((await add({ titles: { en: "Only English" } })).json).toMatchObject({ code: "titles" });
    expect((await add({ titles: { en: "x".repeat(81), "es-MX": "y" } })).json).toMatchObject({ code: "query" });
    expect((await add({ titles: { en: "  ", "es-MX": "y" } })).json).toMatchObject({ code: "query" });
    const noLang = await h.call("POST", `/api/trip/documents?title.en=A&title.es-MX=B`, undefined, { as: ALEX, raw: PDF(), headers: { "content-type": "application/pdf" } });
    expect(noLang.json).toMatchObject({ code: "query" });
    const otherLang = await h.call("POST", `/api/trip/documents?lang=fr&title.en=A&title.es-MX=B`, undefined, { as: ALEX, raw: PDF(), headers: { "content-type": "application/pdf" } });
    expect(otherLang.json).toMatchObject({ code: "query" });
    const big = new Uint8Array(15 * 1024 * 1024 + 1);
    big.set(PDF());
    expect((await add({}, ALEX, big)).status).toBe(413);
    expect(await count("SELECT COUNT(*) AS n FROM documents")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM document_files")).toBe(0);
    expect(await objects()).toEqual([]);

    // A replacement that is not a PDF is refused the same way, and the stored version stays.
    const doc = (await add()).json;
    expect((await replace(doc.id, "en", ALEX, "GIF89a not a pdf")).json).toMatchObject({ code: "not_pdf" });
    expect((await list(BLAIR))[0].languages[0].file?.version).toBe(1);
  });

  it("refuses an upload on a trip with only one language when the file's language is another", async () => {
    // The fixture trip offers two; the other trip one: its language list is the rule.
    await h.addTrip("solo", "solo.test", { ...(await h.call("GET", "/api/trip/settings", undefined, { as: ALEX })).json, name: "Solo Trip", languages: ["en"] });
    const r = await h.call("POST", `/api/trip/documents?${documentAddQuery({ lang: "es-MX", titles: { en: "Guide" } })}`, undefined, { as: ALEX, host: "solo.test", raw: PDF(), headers: { "content-type": "application/pdf" } });
    expect(r.json).toMatchObject({ code: "lang" });
    const ok = await h.call("POST", `/api/trip/documents?${documentAddQuery({ lang: "en", titles: { en: "Guide" } })}`, undefined, { as: ALEX, host: "solo.test", raw: PDF(), headers: { "content-type": "application/pdf" } });
    expect(ok.status, ok.text).toBe(201);
  });

  it("a replacement raises the version, moves the address, and queues the replaced object's deletion; the timer removes it", async () => {
    const doc = (await add()).json;
    const v1 = doc.languages[0].file.url;
    const [oldKey] = await objects();

    const r = await replace(doc.id, "en", ALEX, PDF("second edition"), "", key("w-docs-replace-1"));
    expect(r.status, r.text).toBe(200);
    expect(r.json.languages[0].file).toMatchObject({ version: 2, url: `/api/trip/documents/${doc.id}/files/en/v/2` });
    // A retry with the same key is answered from its receipt: no third version.
    const retried = await replace(doc.id, "en", ALEX, PDF("second edition"), "", key("w-docs-replace-1"));
    expect(retried.headers.get("x-idempotent-replay")).toBe("1");
    expect(retried.text).toBe(r.text);

    const queued = await h.tripDb.prepare("SELECT r2_key, not_before FROM pending_r2_deletions").all<{ r2_key: string; not_before: string | null }>();
    expect(queued.results).toEqual([{ r2_key: oldKey.replace(`trips/${FIXTURE_TRIP.id}/`, ""), not_before: null }]);
    expect((await get(v1, BLAIR)).status).toBe(404);
    const v2 = await get(r.json.languages[0].file.url, BLAIR);
    expect(v2.status).toBe(200);
    expect(v2.text).toContain("second edition");
    expect(v2.headers.get("etag")).toBe(documentEtag(doc.id, "en", 2));

    await h.scheduled();
    expect(await objects()).toHaveLength(1);
    expect(await objects()).not.toContain(oldKey);
    expect(await count("SELECT COUNT(*) AS n FROM pending_r2_deletions")).toBe(0);

    // The other language's first file: it had a title, and gets version 1 (and a new title given with it).
    const es = await replace(doc.id, "es-MX", ALEX, PDF("es"), `?title=${encodeURIComponent("Guía, segunda")}`);
    expect(es.status, es.text).toBe(200);
    expect(es.json.languages[1]).toMatchObject({ lang: "es-MX", title: "Guía, segunda", file: { version: 1 } });
    expect(await count("SELECT COUNT(*) AS n FROM pending_r2_deletions")).toBe(0);
  });

  it("an upload that stops after its file is stored and before its row leaves nothing once the timer has run", async () => {
    h.failD1(/INSERT INTO documents/);
    h.failR2Delete();
    expect((await add({}, ALEX, PDF(), key("w-docs-stop-0001"))).status).toBe(500);
    // The object waits in the deletion queue, not before an hour from now: an upload still running is never cut short.
    expect(await objects()).toHaveLength(1);
    const queued = await h.tripDb.prepare("SELECT not_before FROM pending_r2_deletions").all<{ not_before: string | null }>();
    expect(queued.results).toHaveLength(1);
    expect(Date.parse(queued.results[0].not_before ?? "")).toBeGreaterThan(Date.now() + 50 * 60_000);
    await h.scheduled();
    expect(await objects()).toHaveLength(1);
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z'").run();
    await h.scheduled();
    expect(await objects()).toEqual([]);
    expect(await count("SELECT COUNT(*) AS n FROM documents")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM document_files")).toBe(0);

    // The same for a replacement: the stored version stays, the new object goes, and so does nothing else.
    const doc = (await add()).json;
    h.failD1(/UPDATE document_files/);
    h.failR2Delete();
    expect((await replace(doc.id, "en")).status).toBe(500);
    expect(await objects()).toHaveLength(2);
    await h.tripDb.prepare("UPDATE pending_r2_deletions SET not_before='2026-01-01T00:00:00.000Z' WHERE not_before IS NOT NULL").run();
    await h.scheduled();
    expect(await objects()).toHaveLength(1);
    expect((await get(doc.languages[0].file.url, BLAIR)).status).toBe(200);
  });

  it("owners change titles, audience and topic, order and remove (softly: no longer listed or served, the rows stay)", async () => {
    const a = (await add()).json;
    const b = (await add({ titles: { en: "Airport", "es-MX": "Aeropuerto" } })).json;
    const changed = await h.call("PATCH", `/api/trip/documents/${a.id}`, { titles: { "es-MX": "Equipaje" }, topic: "packing", audience: { kind: "named", ids: [h.id("Casey")] } }, { as: ALEX, headers: key("w-docs-patch-1") });
    expect(changed.status, changed.text).toBe(200);
    expect(changed.json).toMatchObject({ topic: "packing", audience: { kind: "named", ids: [h.id("Casey")] } });
    expect(changed.json.languages.map((l: { title: string }) => l.title)).toEqual(["Packing guide", "Equipaje"]);
    expect((await h.call("PATCH", `/api/trip/documents/${a.id}`, { titles: { en: "" } }, { as: ALEX })).status).toBe(400);
    expect((await h.call("PATCH", `/api/trip/documents/${a.id}`, {}, { as: ALEX })).status).toBe(400);
    expect((await h.call("PATCH", `/api/trip/documents/${a.id}`, { topic: "nowhere" }, { as: ALEX })).status).toBe(400);

    expect((await h.call("PUT", "/api/trip/documents/order", { ids: [b.id, a.id] }, { as: BLAIR })).status).toBe(403);
    expect((await h.call("PUT", "/api/trip/documents/order", { ids: [b.id] }, { as: ALEX })).status).toBe(409);
    const ordered = await h.call("PUT", "/api/trip/documents/order", { ids: [b.id, a.id] }, { as: ALEX });
    expect(ordered.status, ordered.text).toBe(200);
    expect((await list(ALEX)).map((d) => d.id)).toEqual([b.id, a.id]);

    expect((await h.call("DELETE", `/api/trip/documents/${b.id}`, undefined, { as: BLAIR })).status).toBe(403);
    expect((await h.call("DELETE", `/api/trip/documents/${b.id}`, undefined, { as: ALEX, headers: key("w-docs-remove-1") })).status).toBe(200);
    expect((await h.call("DELETE", `/api/trip/documents/${b.id}`, undefined, { as: ALEX })).status).toBe(404);
    expect((await list(ALEX)).map((d) => d.id)).toEqual([a.id]);
    expect((await get(b.languages[0].file.url, ALEX)).status).toBe(404);
    expect((await replace(b.id, "en", ALEX)).status).toBe(404);
    expect(await count("SELECT COUNT(*) AS n FROM documents WHERE removed_at IS NOT NULL")).toBe(1);
    expect(await objects()).toHaveLength(2);
  });

  it.each([
    [{ titles: { en: "Updated guide" } }, { languages: [{ lang: "en", title: "Updated guide" }, { lang: "es-MX" }], topic: "money" }],
    [{ topic: "packing" }, { topic: "packing" }],
  ])("keeps a concurrent audience change when a PATCH sends %j", async (change, expected) => {
    const doc = (await add()).json;
    const path = `/api/trip/documents/${doc.id}`;
    const audience = { kind: "named", ids: [h.id("Blair")] };
    h.beforeNextBatch(async () => {
      const shared = await h.call("PATCH", path, { audience, topic: "money" }, { as: ALEX });
      expect(shared.status, shared.text).toBe(200);
    });

    const options = { as: ALEX, headers: key("w-docs-stale-patch") };
    const stale = await h.call("PATCH", path, change, options);
    expect(stale.status, stale.text).toBe(409);
    expect(await list(ALEX)).toMatchObject([{ audience, topic: "money", languages: doc.languages }]);
    expect(await list(CASEY)).toEqual([]);

    const fresh = await h.call("PATCH", path, change, options);
    expect(fresh.status, fresh.text).toBe(200);
    expect(fresh.json).toMatchObject({ ...expected, audience });
    expect(await list(ALEX)).toEqual([fresh.json]);
    const replay = await h.call("PATCH", path, change, options);
    expect(replay.headers.get("x-idempotent-replay")).toBe("1");
    expect(replay.text).toBe(fresh.text);
  });

  it("keeps what changed with a replacement, for its readers; the next file without it clears it; a title or audience change leaves it (R.11)", async () => {
    const doc = (await add({ audience: { kind: "named", ids: [h.id("Blair")] } })).json;
    expect(doc).not.toHaveProperty("changeNote");
    const said = async (as = BLAIR) => ((await list(as)) as unknown as { changeNote?: string }[]).map((d) => d.changeNote ?? null);
    const note = (text: string) => `?${new URLSearchParams({ note: text })}`;

    const r = await replace(doc.id, "en", ALEX, PDF("v2"), note("  New <north> entrance  "));
    expect(r.json.changeNote).toBe("New <north> entrance");
    expect(await said()).toEqual(["New <north> entrance"]);
    // Not for them: no document, so no line either.
    expect(await said(CASEY)).toEqual([]);
    // The other language's file in the same save carries the same line.
    expect((await replace(doc.id, "es-MX", ALEX, PDF("es"), note("New <north> entrance"))).json.changeNote).toBe("New <north> entrance");

    const patched = await h.call("PATCH", `/api/trip/documents/${doc.id}`, { titles: { en: "Renamed" }, audience: { kind: "travelers" } }, { as: ALEX });
    expect(patched.json.changeNote).toBe("New <north> entrance");
    expect(await said()).toEqual(["New <north> entrance"]);

    // An older app sends no line: the replacement works, and the old line does not stay.
    const bare = await replace(doc.id, "en", ALEX, PDF("v3"));
    expect(bare.status, bare.text).toBe(200);
    expect(bare.json).not.toHaveProperty("changeNote");
    expect(await said()).toEqual([null]);
    await replace(doc.id, "en", ALEX, PDF("v4"), note("Back again"));
    expect((await replace(doc.id, "en", ALEX, PDF("v5"), note("   "))).json).not.toHaveProperty("changeNote");
  });

  it("takes one line of 140 characters for what changed, and refuses more or a line break, storing nothing (R.11)", async () => {
    const doc = (await add()).json;
    for (const bad of ["x".repeat(141), "one\ntwo", "one\u2028two"]) {
      const r = await replace(doc.id, "en", ALEX, PDF("no"), `?${new URLSearchParams({ note: bad })}`);
      expect([r.status, r.json.code], JSON.stringify(bad)).toEqual([400, "note"]);
    }
    expect(await objects()).toHaveLength(1);
    const ok = await replace(doc.id, "en", ALEX, PDF("yes"), `?note=${"x".repeat(140)}`);
    expect(ok.json.changeNote).toBe("x".repeat(140));
  });

  it("logs what happened, never a title or what the file says", async () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(JSON.stringify(l)));
    try {
      const doc = (await add({ titles: { en: "Secret walk-through", "es-MX": "Recorrido secreto" } }, ALEX, PDF("secret contents"))).json;
      await replace(doc.id, "en", ALEX, PDF("secret again"), "?note=secret+change");
      await replace(doc.id, "en", ALEX, PDF("secret more"), `?note=${"secret".repeat(30)}`);
      await h.call("PATCH", `/api/trip/documents/${doc.id}`, { titles: { en: "Another secret title" } }, { as: ALEX });
      await add({ titles: { en: "Secret refused", "es-MX": "x" } }, ALEX, "secret, not a pdf");
    } finally {
      setLogSink(null);
    }
    const all = lines.join("\n");
    for (const event of ["trip.document_added", "trip.document_file_stored", "trip.document_changed", "trip.document_refused"]) expect(all, event).toContain(event);
    expect(all).not.toMatch(/secret|recorrido/i);
  });
});
