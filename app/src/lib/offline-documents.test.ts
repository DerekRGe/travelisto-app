// @vitest-environment jsdom
/**
 * Trip documents with no signal (roadmap F.6): the documents' group of the offline copy. A file is kept when first opened and by
 * Save for offline (counted in its result); a replaced version takes the old one's place on the next sync and a removed document's
 * copy is deleted; sign-out and an account change clear it as they clear the private plan; nothing is kept for a follower.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentLanguage, TripDocument } from "@/shared/trip-documents";
import { type FakeCacheStorage, installFakeCaches } from "@/test/fake-caches";
import { installFixtureSettings } from "@/test/trip-settings";
import { fetchDocumentFile } from "./document-file";
import { loadDocuments, resetDocuments } from "./documents";
import { useSavedDocuments } from "./documents-saved";
import { clearPrivateOfflineData, DOCUMENTS_CACHE, saveForOffline } from "./offline";
import {
  forgetSavedDocuments,
  keepDocumentFile,
  readSavedDocumentFile,
  readSavedDocumentList,
  refreshSavedDocuments,
  resetSavedDocuments,
  savedDocumentUrls,
  syncSavedDocuments,
} from "./offline-documents";

const role = vi.hoisted(() => ({ traveler: true }));
vi.mock("./people", () => ({ useOptionalPeople: () => ({ isTraveler: role.traveler, isFamily: !role.traveler, myId: "acc-1" }) }));

installFixtureSettings({ languages: ["en", "es-MX"] });

const url = (id: string, lang: string, v: number) => `/api/trip/documents/${id}/files/${lang}/v/${v}`;
const lang = (id: string, l: DocumentLanguage["lang"], v: number | null): DocumentLanguage => ({
  lang: l,
  title: `${id} ${l}`,
  file: v ? { contentType: "application/pdf", size: 1000, version: v, updatedAt: "2027-01-03T10:00:00.000Z", url: url(id, l, v) } : null,
});
const doc = (id: string, languages: DocumentLanguage[]): TripDocument => ({ id, languages, audience: { kind: "travelers" }, topic: null, position: 0, addedBy: "acc-2", createdAt: "2027-01-03T10:00:00.000Z", updatedAt: "2027-01-03T10:00:00.000Z" });
const pdf = async (text = "%PDF-1.4 a") => new TextEncoder().encode(text).buffer as ArrayBuffer;
const text = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);
const abs = (path: string) => new URL(path, window.location.origin).href;

let caches: FakeCacheStorage;
/** The server: every listed file's bytes, the list, and what fetch was asked for. */
function server(opts: { list?: TripDocument[]; gone?: string[]; down?: boolean } = {}) {
  const asked: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    asked.push(u.pathname);
    if (opts.down) throw new TypeError("Failed to fetch");
    if (opts.gone?.includes(u.pathname)) return new Response("{}", { status: 404 });
    if (u.pathname === "/api/trip/documents") return Response.json({ documents: opts.list ?? [] });
    return new Response(`%PDF ${u.pathname}`, { status: 200, headers: { "content-type": "application/pdf" } });
  });
  return asked;
}

beforeEach(() => {
  caches = installFakeCaches();
  localStorage.clear();
  resetSavedDocuments();
  resetDocuments();
  role.traveler = true;
});
afterEach(() => vi.restoreAllMocks());

describe("kept when first opened", () => {
  it("a traveler's reader keeps the file, and reads it back with no signal, saying when it was saved", async () => {
    server();
    const r = await fetchDocumentFile(url("d1", "en", 1), { keep: true });
    expect(r.ok).toBe(true);
    expect(caches.urls(DOCUMENTS_CACHE)).toEqual([abs(url("d1", "en", 1))]);
    expect(savedDocumentUrls()?.has(url("d1", "en", 1))).toBe(true);

    vi.restoreAllMocks();
    server({ down: true });
    const offline = await fetchDocumentFile(url("d1", "en", 1), { keep: true });
    expect(offline.ok && text(offline.bytes)).toBe(`%PDF ${url("d1", "en", 1)}`);
    expect(offline.ok && offline.savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("with no signal and no copy, says so (the reader's 'not saved on this device')", async () => {
    server({ down: true });
    expect(await fetchDocumentFile(url("d1", "en", 1), { keep: true })).toEqual({ ok: false, problem: "offline" });
  });

  it("nothing is kept without `keep` (a follower never has it), and a file the server no longer serves loses its copy", async () => {
    server({ gone: [url("d1", "en", 1)] });
    await fetchDocumentFile(url("d2", "en", 1), { keep: false });
    expect(await caches.has(DOCUMENTS_CACHE)).toBe(false);
    await keepDocumentFile(url("d1", "en", 1), await pdf(), Date.now());
    expect(await fetchDocumentFile(url("d1", "en", 1), { keep: true })).toEqual({ ok: false, problem: "gone" });
    expect(caches.urls(DOCUMENTS_CACHE)).toEqual([]);
  });

  it("an answer that was on its way during a sign-out is not kept", async () => {
    const startedAt = Date.now() - 10;
    await clearPrivateOfflineData();
    await keepDocumentFile(url("d1", "en", 1), await pdf(), startedAt);
    expect(await readSavedDocumentFile(url("d1", "en", 1))).toBeNull();
  });
});

describe("the next sync: the list kept, a replaced version takes the old one's place, a removed document's copy deleted", () => {
  it("replaces, deletes and keeps the list", async () => {
    await keepDocumentFile(url("d1", "en", 1), await pdf(), Date.now());
    await keepDocumentFile(url("d1", "es-MX", 1), await pdf(), Date.now());
    await keepDocumentFile(url("d2", "en", 3), await pdf(), Date.now());
    const list = [doc("d1", [lang("d1", "en", 2), lang("d1", "es-MX", 1)])];
    const asked = server({ list });
    await syncSavedDocuments(list, Date.now());
    expect(caches.urls(DOCUMENTS_CACHE).sort()).toEqual([abs("/api/trip/documents"), abs(url("d1", "en", 2)), abs(url("d1", "es-MX", 1))].sort());
    expect(asked).toEqual([url("d1", "en", 2)]);
    expect(await readSavedDocumentList()).toEqual(list);
  });

  it("a document no longer for this person (not listed) loses its copy; a list refused (off the trip) clears them all", async () => {
    await keepDocumentFile(url("d9", "en", 1), await pdf(), Date.now());
    server({ list: [] });
    await syncSavedDocuments([], Date.now());
    expect(caches.urls(DOCUMENTS_CACHE)).toEqual([abs("/api/trip/documents")]);
    await forgetSavedDocuments();
    expect(await caches.has(DOCUMENTS_CACHE)).toBe(false);
  });

  it("with no signal, the Documents page gets the list kept on this device", async () => {
    const list = [doc("d1", [lang("d1", "en", 1)])];
    server({ list });
    await loadDocuments("acc-1");
    await vi.waitFor(async () => expect(await readSavedDocumentList()).toEqual(list));
    resetDocuments();
    vi.restoreAllMocks();
    server({ down: true });
    const { useDocuments } = await import("./documents");
    const { result } = renderHook(() => useDocuments());
    await vi.waitFor(() => expect(result.current.status).toBe("offline"));
    expect(result.current.documents?.map((d) => d.id)).toEqual(["d1"]);
  });
});

describe("Save for offline: the documents group", () => {
  const list = [doc("d1", [lang("d1", "en", 1), lang("d1", "es-MX", 2)]), doc("d2", [lang("d2", "en", 1), lang("d2", "es-MX", null)])];
  beforeEach(() => {
    Object.defineProperty(navigator, "serviceWorker", { value: { controller: {} }, configurable: true });
  });

  it("keeps the list and every current file, counted in the card's result", async () => {
    const asked = server({ list });
    const rec = await saveForOffline({ points: [], traveler: true, includeDocuments: true }, () => {});
    expect(asked.filter((p) => p.startsWith("/api/trip/documents"))).toEqual([
      "/api/trip/documents", url("d1", "en", 1), url("d1", "es-MX", 2), url("d2", "en", 1),
    ]);
    expect(rec.groups.documents).toEqual({ total: 4, missing: 0 });
    expect(caches.urls(DOCUMENTS_CACHE)).toHaveLength(4);
    expect((await readSavedDocumentFile(url("d1", "en", 1)))?.savedAt).toMatch(/^\d{4}-/);
  });

  it("a file that does not come is missing in the result", async () => {
    server({ list, gone: [url("d2", "en", 1)] });
    const rec = await saveForOffline({ points: [], traveler: true, includeDocuments: true }, () => {});
    expect(rec.groups.documents).toEqual({ total: 4, missing: 1 });
    expect(rec.status).toBe("partial");
  });

  it("drops copies of documents no longer listed", async () => {
    await keepDocumentFile(url("d7", "en", 1), await pdf(), Date.now());
    server({ list });
    await saveForOffline({ points: [], traveler: true, includeDocuments: true }, () => {});
    expect(caches.urls(DOCUMENTS_CACHE)).not.toContain(abs(url("d7", "en", 1)));
  });

  it("preserves offline copies and reports a missing group if the list is unavailable", async () => {
    server({ list });
    await saveForOffline({ points: [], traveler: true, includeDocuments: true }, () => {});
    server({ gone: ["/api/trip/documents"] });
    const rec = await saveForOffline({ points: [], traveler: true, includeDocuments: true, onlyMissing: true }, () => {});
    expect(rec.status).toBe("partial");
    expect(rec.groups.documents).toEqual({ total: 1, missing: 1 });
    expect(await readSavedDocumentList()).toEqual(list);
    expect(caches.urls(DOCUMENTS_CACHE)).toHaveLength(4);
  });

  it("is never kept for a follower", async () => {
    const asked = server({ list });
    const rec = await saveForOffline({ points: [], traveler: false, includeDocuments: true }, () => {});
    expect(rec.groups.documents).toBeUndefined();
    expect(asked.some((p) => p.startsWith("/api/trip/documents"))).toBe(false);
    expect(await caches.has(DOCUMENTS_CACHE)).toBe(false);
  });
});

describe("cleared on sign-out and an account change", () => {
  it("clearPrivateOfflineData deletes every kept document and the list, and the device then holds none", async () => {
    await keepDocumentFile(url("d1", "en", 1), await pdf(), Date.now());
    server({ list: [] });
    await syncSavedDocuments([doc("d1", [lang("d1", "en", 1)])], Date.now());
    expect(savedDocumentUrls()?.size).toBe(1);
    await clearPrivateOfflineData();
    expect(await caches.has(DOCUMENTS_CACHE)).toBe(false);
    await vi.waitFor(() => expect(savedDocumentUrls()?.size).toBe(0));
    expect(await readSavedDocumentList()).toBeNull();
  });
});

describe("useSavedDocuments answers truthfully", () => {
  const both = doc("d1", [lang("d1", "en", 1), lang("d1", "es-MX", 1)]);

  it("knows once the cache is looked at; a document counts as saved only when every current file is", async () => {
    const { result } = renderHook(() => useSavedDocuments());
    await vi.waitFor(() => expect(result.current.known).toBe(true));
    expect(result.current.has(both)).toBe(false);
    const enFile = await pdf();
    await act(() => keepDocumentFile(url("d1", "en", 1), enFile, Date.now()));
    expect(result.current.has(both)).toBe(false);
    const esFile = await pdf();
    await act(() => keepDocumentFile(url("d1", "es-MX", 1), esFile, Date.now()));
    expect(result.current.has(both)).toBe(true);
    // A newer version is not on the device until it is kept.
    expect(result.current.has(doc("d1", [lang("d1", "en", 2), lang("d1", "es-MX", 1)]))).toBe(false);
  });

  it("says nothing for a follower", async () => {
    role.traveler = false;
    await refreshSavedDocuments();
    const { result } = renderHook(() => useSavedDocuments());
    expect(result.current.known).toBe(false);
  });
});
