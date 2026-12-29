// @vitest-environment jsdom
/** Trip documents in the app: what a reader is shown, the writes' requests and refusals, and what is new since the last visit. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/en";
import type { DocumentFile, DocumentLanguage, TripDocument } from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";
import { installFixtureSettings } from "../test/trip-settings";
import {
  addDocument,
  changeDocument,
  countDocumentNews,
  documentFileFor,
  documentFileLangs,
  documentNews,
  documentPath,
  documentReplacedAt,
  fileReplacedSinceOpened,
  documentTitle,
  loadDocuments,
  markDocumentOpened,
  markDocumentsVisited,
  problemOf,
  problemWordKey,
  putDocumentFile,
  readDocumentsSeen,
  removeDocument,
  reorderDocuments,
  resetDocuments,
  resetDocumentsSeen,
  syncDocumentsSeen,
  type DocumentProblem,
} from "./documents";
import { ApiError } from "./people-api";

const file = (version: number, updatedAt: string): DocumentFile => ({ contentType: "application/pdf", size: 1000, version, updatedAt, url: "/x" });
const lang = (l: DocumentLanguage["lang"], title: string, f: DocumentFile | null): DocumentLanguage => ({ lang: l, title, file: f });
function doc(id: string, languages: DocumentLanguage[], createdAt = "2027-01-03T10:00:00.000Z", position = 0): TripDocument {
  return { id, languages, audience: { kind: "travelers" }, topic: null, position, addedBy: "acc-1", createdAt, updatedAt: createdAt };
}

describe("what a reader is shown", () => {
  const both = doc("d1", [lang("en", "Packing list", file(1, "2027-01-03T10:00:00.000Z")), lang("es-MX", "Lista de equipaje", file(1, "2027-01-03T10:00:01.000Z"))]);
  const enOnly = doc("d2", [lang("en", "Trail map", file(1, "2027-01-03T10:00:00.000Z"))]);
  const esFileEnTitle = doc("d3", [lang("en", "Airport", null), lang("es-MX", "Aeropuerto", file(2, "2027-01-05T10:00:00.000Z"))]);

  it("the title in the reader's language, else the other language's, said which", () => {
    expect(documentTitle(both, "es-MX")).toEqual({ title: "Lista de equipaje", lang: "es-MX", inReaderLang: true });
    expect(documentTitle(enOnly, "es-MX")).toEqual({ title: "Trail map", lang: "en", inReaderLang: false });
    expect(documentTitle(enOnly, "en")).toEqual({ title: "Trail map", lang: "en", inReaderLang: true });
  });

  it("opens the chosen language's file, else the reader's, else the first there is; none when there is no file", () => {
    expect(documentFileFor(both, "es-MX")?.lang).toBe("es-MX");
    expect(documentFileFor(both, "es-MX", "en")?.lang).toBe("en");
    expect(documentFileFor(enOnly, "es-MX")?.lang).toBe("en");
    expect(documentFileFor(esFileEnTitle, "en")?.lang).toBe("es-MX");
    expect(documentFileFor(esFileEnTitle, "en", "en")?.lang).toBe("es-MX");
    expect(documentFileFor(doc("d4", [lang("en", "Soon", null)]), "en")).toBeNull();
  });

  it("lists the languages with a file, and when a file was last replaced", () => {
    expect(documentFileLangs(both)).toEqual(["en", "es-MX"]);
    expect(documentFileLangs(esFileEnTitle)).toEqual(["es-MX"]);
    expect(documentReplacedAt(both)).toBeNull();
    expect(documentReplacedAt(esFileEnTitle)).toBe("2027-01-05T10:00:00.000Z");
    expect(documentPath("a b")).toBe("/documents/a%20b");
  });
});

describe("the writes", () => {
  type Sent = { method: string; path: string; search: string; key: string | null; type: string | null; body: unknown };
  let sent: Sent[] = [];
  let answer: (s: Sent) => Response = () => json({});
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  beforeEach(() => {
    sent = [];
    resetDocuments();
    installFixtureSettings({ languages: ["en", "es-MX"] });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const u = new URL(url, "https://trip.example");
      const h = new Headers(init.headers);
      const s = { method: init.method ?? "GET", path: u.pathname, search: u.search, key: h.get("x-idempotency-key"), type: h.get("content-type"), body: init.body };
      sent.push(s);
      return answer(s);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    answer = () => json({});
  });
  const pdf = () => new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const made = (id: string, langs: DocumentLanguage["lang"][]) => doc(id, langs.map((l) => lang(l, `t-${l}`, file(1, "2027-01-03T10:00:00.000Z"))));

  it("adds the first file with the document, then the other language's file, each with its own key", async () => {
    answer = (s) => (s.method === "POST" ? json(made("new-1", ["es-MX"]), 201) : json(made("new-1", ["en", "es-MX"])));
    const r = await addDocument({ files: { en: pdf(), "es-MX": pdf() }, titles: { en: "Packing", "es-MX": "Equipaje" }, first: "es-MX", audience: { kind: "named", ids: ["acc-2"] } });
    expect(r).toMatchObject({ ok: true, value: { doc: { id: "new-1" }, failed: [] } });
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /api/trip/documents", "PUT /api/trip/documents/new-1/files/en"]);
    const q = new URLSearchParams(sent[0].search);
    expect([q.get("lang"), q.get("title.en"), q.get("title.es-MX"), q.getAll("for")]).toEqual(["es-MX", "Packing", "Equipaje", ["acc-2"]]);
    expect(sent.every((s) => s.type === "application/pdf" && s.key?.startsWith("w-"))).toBe(true);
    expect(new Set(sent.map((s) => s.key)).size).toBe(2);
  });

  it("keeps the document when the second file fails, and says which language and why", async () => {
    answer = (s) => (s.method === "POST" ? json(made("new-1", ["en"]), 201) : json({ error: "no", code: "not_pdf" }, 400));
    const r = await addDocument({ files: { en: pdf(), "es-MX": pdf() }, titles: { en: "A", "es-MX": "B" } });
    expect(r).toMatchObject({ ok: true, value: { doc: { id: "new-1" }, failed: [{ lang: "es-MX", problem: "not_pdf" }] } });
  });

  it("refuses before sending: a missing title, no file, offline", async () => {
    expect(await addDocument({ files: { en: pdf() }, titles: { en: "Only English" } })).toEqual({ ok: false, problem: "titles" });
    expect(await addDocument({ files: {}, titles: { en: "A", "es-MX": "B" } })).toEqual({ ok: false, problem: "query" });
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    try {
      expect(await removeDocument("d1")).toEqual({ ok: false, problem: "offline" });
    } finally {
      delete (navigator as { onLine?: boolean }).onLine;
    }
    expect(sent).toEqual([]);
  });

  it("returns the Worker's refusals as their code, and a replace that lost the race as `changed`", async () => {
    answer = () => json({ error: "too big", code: "too_large" }, 413);
    expect(await putDocumentFile("d1", "en", pdf())).toEqual({ ok: false, problem: "too_large" });
    answer = () => json({ error: "The document changed meanwhile" }, 409);
    expect(await putDocumentFile("d1", "en", pdf(), "New title")).toEqual({ ok: false, problem: "changed" });
    expect(sent[1].search).toBe("?title=New+title");
  });

  it("changes, reorders and removes with JSON bodies, updating the shared list", async () => {
    answer = () => json({ documents: [made("a", ["en"]), { ...made("b", ["en"]), position: 1 }] });
    await loadDocuments("acc-1");
    answer = (s) => (s.method === "PATCH" ? json({ ...made("a", ["en"]), topic: "packing" }) : s.method === "PUT" ? json({ ids: ["b", "a"] }) : json({ ok: true }));
    expect(await changeDocument("a", { topic: "packing" })).toMatchObject({ ok: true, value: { topic: "packing" } });
    expect(JSON.parse(sent.at(-1)!.body as string)).toEqual({ topic: "packing" });
    expect(await reorderDocuments(["b", "a"])).toEqual({ ok: true, value: ["b", "a"] });
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "/api/trip/documents/order" });
    expect(await removeDocument("b")).toEqual({ ok: true, value: true });
    expect(await changeDocument("a", {})).toEqual({ ok: false, problem: "titles" });
  });

  it("every problem has words in the catalogue", () => {
    const all: DocumentProblem[] = ["type", "not_pdf", "empty", "too_large", "length", "lang", "titles", "query", "audience", "offline", "too_many", "not_set_up", "changed", "forbidden", "not_found", "failed"];
    for (const p of all) expect(en.documents.problem[problemWordKey(p)], p).toBeDefined();
    expect(problemOf(new ApiError("x", 0))).toBe("offline");
    expect(problemOf(new ApiError("x", 429))).toBe("too_many");
    expect(problemOf(new ApiError("x", 503))).toBe("not_set_up");
    expect(problemOf(new Error("x"))).toBe("failed");
  });
});

describe("new since your last visit", () => {
  const ACC = "acc-1";
  const T10 = "2027-01-03T10:00:00.000Z";
  const T20 = "2027-01-13T10:00:00.000Z";
  const T21 = "2027-01-14T10:00:00.000Z";
  let puts: unknown[] = [];
  beforeEach(() => {
    localStorage.clear();
    resetDocumentsSeen();
    puts = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
      if (init.method === "PUT") puts.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ seen: { visit: null, opened: {} } }), { status: 200, headers: { "content-type": "application/json" } });
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const added = doc("a", [lang("en", "A", file(1, T10))], T10);
  const later = doc("b", [lang("en", "B", file(1, T20))], T20);
  const replaced = { ...added, languages: [lang("en", "A", file(2, T21))] };

  it("marks nothing new on a first visit", () => {
    const seen = readDocumentsSeen(ACC);
    expect(seen.visit).toBeNull();
    expect(documentNews(later, seen)).toBeNull();
    expect(countDocumentNews([added, later], seen)).toEqual({ added: 0, updated: 0 });
  });

  it("after a visit, a document added since is new and a replaced file is a new version; the visit is sent to the server", () => {
    markDocumentsVisited(ACC, [added]);
    const seen = readDocumentsSeen(ACC);
    expect(seen.visit).toBe(T10);
    expect(puts).toEqual([{ visit: T10 }]);
    expect(documentNews(added, seen)).toBeNull();
    expect(documentNews(later, seen)).toBe("new");
    expect(documentNews(replaced, seen)).toBe("newVersion");
    expect(countDocumentNews([replaced, later], seen)).toEqual({ added: 1, updated: 1 });
  });

  it("an empty list is a visit: anything added after it is new", () => {
    markDocumentsVisited(ACC, []);
    expect(documentNews(added, readDocumentsSeen(ACC))).toBe("new");
  });

  it("opening a file clears the document's mark and is sent, until that file is replaced", () => {
    markDocumentsVisited(ACC, [added]);
    markDocumentOpened(ACC, "b", "en", T20);
    expect(puts.at(-1)).toEqual({ opened: [{ id: "b", lang: "en", at: T20 }] });
    expect(documentNews(later, readDocumentsSeen(ACC))).toBeNull();
    const newer = { ...later, languages: [lang("en", "B", file(2, "2027-01-18T10:00:00.000Z"))] };
    expect(documentNews(newer, readDocumentsSeen(ACC))).toBe("newVersion");
    // The same mark again is not sent twice.
    const sent = puts.length;
    markDocumentOpened(ACC, "b", "en", T20);
    expect(puts).toHaveLength(sent);
  });

  it("a file replaced after it was opened stays a new version through later visits, until the new one is opened (issue #85)", () => {
    markDocumentsVisited(ACC, [added]);
    markDocumentOpened(ACC, "a", "en", T10);
    // Two more visits to the list, the second one showing the replaced file: the mark is not used up by passing the list.
    markDocumentsVisited(ACC, [added, later]);
    markDocumentsVisited(ACC, [replaced, later]);
    const seen = readDocumentsSeen(ACC);
    expect(seen.visit).toBe(T21);
    expect(documentNews(replaced, seen)).toBe("newVersion");
    expect(fileReplacedSinceOpened(seen, "a", "en", T21)).toBe(true);
    expect(countDocumentNews([replaced, later], seen)).toEqual({ added: 0, updated: 1 });
    // Opening the old file again (a list that refreshed under the reader) does not acknowledge the new one.
    markDocumentOpened(ACC, "a", "en", T10);
    expect(documentNews(replaced, readDocumentsSeen(ACC))).toBe("newVersion");
    markDocumentOpened(ACC, "a", "en", T21);
    expect(documentNews(replaced, readDocumentsSeen(ACC))).toBeNull();
    expect(fileReplacedSinceOpened(readDocumentsSeen(ACC), "a", "en", T21)).toBe(false);
  });

  it("only the language that was opened counts: the other language's file being replaced is not this reader's new version", () => {
    const two = doc("a", [lang("en", "A", file(1, T10)), lang("es-MX", "A", file(1, T10))], T10);
    markDocumentsVisited(ACC, [two]);
    markDocumentOpened(ACC, "a", "en", T10);
    const esReplaced = { ...two, languages: [lang("en", "A", file(1, T10)), lang("es-MX", "A", file(2, T21))] };
    const seen = readDocumentsSeen(ACC);
    expect(documentNews(esReplaced, seen)).toBeNull();
    expect(fileReplacedSinceOpened(seen, "a", "es-MX", T21)).toBe(false);
    const enReplaced = { ...two, languages: [lang("en", "A", file(2, T21)), lang("es-MX", "A", file(1, T10))] };
    expect(documentNews(enReplaced, seen)).toBe("newVersion");
  });

  it("a replaced file nobody opened is marked for one visit only, and one opened by a link before any visit is marked", () => {
    markDocumentsVisited(ACC, [added]);
    markDocumentsVisited(ACC, [replaced]);
    expect(documentNews(replaced, readDocumentsSeen(ACC))).toBeNull();
    // Another account: opened from a notification, never on the list.
    markDocumentOpened("acc-2", "a", "en", T10);
    expect(documentNews(replaced, readDocumentsSeen("acc-2"))).toBe("newVersion");
  });

  it("the device's copy is per account, survives a reload, and drops a copy from before the marks were per language", () => {
    markDocumentsVisited(ACC, [added]);
    expect(readDocumentsSeen("acc-2").visit).toBeNull();
    resetDocumentsSeen();
    expect(readDocumentsSeen(ACC).visit).toBe(T10);
    expect(readDocumentsSeen(null)).toEqual({ visit: null, opened: {} });
    localStorage.setItem(`${tripSettings().storagePrefix}.documents.seen.acc-3`, JSON.stringify({ visit: T10, opened: { a: T10, b: { en: T20, xx: T20 } } }));
    expect(readDocumentsSeen("acc-3")).toEqual({ visit: T10, opened: { b: { en: T20 } } });
  });

  it("a later visit moves the marker forward, never back, and a removed document's opened mark is dropped", () => {
    markDocumentsVisited(ACC, [added]);
    markDocumentOpened(ACC, "a", "en", T10);
    markDocumentOpened(ACC, "b", "en", T20);
    markDocumentsVisited(ACC, [later]);
    const seen = readDocumentsSeen(ACC);
    expect(seen.visit).toBe(T20);
    expect(seen.opened).toEqual({ b: { en: T20 } });
    markDocumentsVisited(ACC, [added]);
    expect(readDocumentsSeen(ACC).visit).toBe(T20);
  });

  it("the marks are the person's: a list brings the server's, and what only this device had is sent (issue #85)", () => {
    // Read on another device: this one has never seen the list.
    syncDocumentsSeen(ACC, [replaced, later], { visit: T20, opened: { a: { en: T10 } } });
    const seen = readDocumentsSeen(ACC);
    expect(seen).toEqual({ visit: T20, opened: { a: { en: T10 } } });
    expect(documentNews(replaced, seen)).toBe("newVersion");
    expect(documentNews(later, seen)).toBeNull();
    expect(puts).toEqual([]);
    // Marks made here with no signal, and one of a document no longer listed: the server gets what it lacks, nothing else.
    markDocumentOpened(ACC, "a", "en", T21);
    markDocumentOpened(ACC, "gone", "en", T10);
    puts = [];
    syncDocumentsSeen(ACC, [replaced, later], { visit: T21, opened: { a: { en: T10 }, b: { en: T20 } } });
    expect(puts).toEqual([{ opened: [{ id: "a", lang: "en", at: T21 }] }]);
    expect(readDocumentsSeen(ACC)).toEqual({ visit: T21, opened: { a: { en: T21 }, b: { en: T20 } } });
    // A list kept on the device has no marks: the copy is left as it is.
    syncDocumentsSeen(ACC, [], undefined);
    expect(readDocumentsSeen(ACC).opened.a).toEqual({ en: T21 });
  });
});
