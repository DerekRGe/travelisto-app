/**
 * Trip documents in the app (roadmap phase F; the design is docs/evidence/F.2): the list, the writes, what a reader is shown, and what
 * is new since their last visit. The routes and the shapes are F.1's (src/shared/trip-documents.ts, worker/documents.ts).
 *
 *   const { documents, status, reload } = useDocuments()       // the trip's documents this person may see, in the order set (travelers only)
 *   const r = await addDocument({ files: { en: file }, titles })  // r.ok ? r.value.doc : t.documents.problem[problemWordKey(r.problem)]
 *   documentTitle(doc, lang())                                  // the title to show, and in which language it is written
 *   documentFileFor(doc, lang())                                // which language's file to open
 *   const seen = useDocumentsVisit(documents)                    // the Documents page: the marks as they were, and records this visit
 *   documentNews(doc, seen)                                     // "new" | "newVersion" | null
 *   fileReplacedSinceOpened(seen, id, lang, at)                 // this file replaced the one this person opened before
 *
 * Not the write queue (F.2, form.md): a 15 MB file waiting unseen on a phone is worse than saying "Adding a document needs signal." before
 * anything is sent. Each write is one direct request with an idempotency key of its own (worker/idempotency.ts), as the Journal's are, and
 * a refusal comes back as a `DocumentProblem` for the form to say in F.2's words. A follower is never sent a request: the Worker refuses
 * them every route anyway.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Catalog } from "@/i18n";
import { LANGS, type Lang } from "@/shared/languages";
import {
  DOCUMENT_REFUSALS,
  DOCUMENT_SEEN_MAX,
  DOCUMENT_TYPE,
  DocumentAddSchema,
  DocumentNoteSchema,
  DocumentChangeSchema,
  DocumentOrderSchema,
  DocumentTitleSchema,
  documentAddQuery,
  missingTitles,
  type DocumentAudience,
  type DocumentChange,
  type DocumentFile,
  type DocumentLanguage,
  type DocumentList,
  type DocumentRefusal,
  type DocumentSeenChange,
  type DocumentsSeen,
  type DocumentTitles,
  type DocumentTopic,
  type TripDocument,
} from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";
import { forgetSavedDocuments, readSavedDocumentList, syncSavedDocuments } from "./offline-documents";
import { ApiError, request } from "./people-api";
import { useOptionalPeople } from "./people";
import { newWriteId, writeHeaders } from "./write-queue";

const enc = encodeURIComponent;
const BASE = "/api/trip/documents";
/** An upload of up to 15 MB on a slow phone connection takes longer than the app's usual 15 s. */
const UPLOAD_TIMEOUT_MS = 180_000;

/** The reader's address of a document (a prep task's `link`, a day's stop and a notification point here too). */
export const documentPath = (id: string): string => `/documents/${enc(id)}`;

// ---------- what a reader is shown ----------

/** The languages a document has a file in, in the trip's language order. */
export const documentFileLangs = (doc: Pick<TripDocument, "languages">): Lang[] => doc.languages.filter((l) => l.file).map((l) => l.lang);

/**
 * The title to show a reader: theirs when the document has one, else the first other language's (F.2: "the other language's, marked").
 * `lang` is the language it is written in (the element's `lang` attribute); `inReaderLang` is false when it should be marked.
 */
export function documentTitle(doc: Pick<TripDocument, "languages">, reader: Lang): { title: string; lang: Lang; inReaderLang: boolean } {
  const own = doc.languages.find((l) => l.lang === reader && l.title);
  const shown = own ?? doc.languages.find((l) => l.title) ?? doc.languages[0];
  if (!shown) return { title: "", lang: reader, inReaderLang: true };
  return { title: shown.title, lang: shown.lang, inReaderLang: shown.lang === reader };
}

/**
 * Which language's file to open: `want` (the reader's language switch) when it has a file, else the reader's language, else the first
 * language that has one. Null when the document has no file at all (a title added before its file).
 */
export function documentFileFor(doc: Pick<TripDocument, "languages">, reader: Lang, want?: Lang): (DocumentLanguage & { file: DocumentFile }) | null {
  const has = (l: DocumentLanguage): l is DocumentLanguage & { file: DocumentFile } => !!l.file;
  return (
    doc.languages.filter(has).find((l) => l.lang === want) ?? doc.languages.filter(has).find((l) => l.lang === reader) ?? doc.languages.find(has) ?? null
  );
}

/** When a file of the document was last replaced (a version after the first), or null when none has been. */
export function documentReplacedAt(doc: Pick<TripDocument, "languages">): string | null {
  let at: string | null = null;
  for (const l of doc.languages) if (l.file && l.file.version > 1 && (!at || l.file.updatedAt > at)) at = l.file.updatedAt;
  return at;
}

// ---------- the list ----------

/** `idle`: not asked (a follower, nobody signed in). `offline`: the request could not reach the server. */
export type DocumentsStatus = "idle" | "loading" | "ready" | "failed" | "offline";
export interface DocumentsState {
  /** The documents this person may see, in the order set; null until loaded. */
  documents: TripDocument[] | null;
  status: DocumentsStatus;
}

const IDLE: DocumentsState = { documents: null, status: "idle" };
let state: DocumentsState = IDLE;
/** Whose list `state` is (an account id): another account's list is never shown. */
let owner: string | null = null;
let inFlight: Promise<void> | null = null;
let generation = 0;
/** When the list on screen was last answered by the server (ms); 0 when it never was. */
let loadedAt = 0;
/**
 * A list older than this is asked again when the app comes back to the front, so a version replaced while the app sat in the
 * background shows its "New version" mark without a reload (issue #85).
 */
export const DOCUMENTS_STALE_MS = 5 * 60_000;
const listeners = new Set<() => void>();

function set(next: DocumentsState) {
  state = next;
  for (const l of listeners) l();
}
/** Change the loaded list (after a write). Does nothing before a list is loaded. */
function edit(f: (docs: TripDocument[]) => TripDocument[]) {
  if (state.documents) set({ ...state, documents: f(state.documents) });
}
const sortDocs = (docs: TripDocument[]) => [...docs].sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
const upsert = (doc: TripDocument) => edit((docs) => sortDocs([...docs.filter((d) => d.id !== doc.id), doc]));

/**
 * Load the list for this account (once; `force` asks again). Used by `useDocuments`; call it directly to refresh after a change made
 * elsewhere (a notification, the reader finding a newer version).
 */
export function loadDocuments(account: string | null, opts: { force?: boolean } = {}): Promise<void> {
  if (account !== owner) {
    owner = account;
    generation++;
    inFlight = null;
    loadedAt = 0;
    set(IDLE);
  }
  if (inFlight) return inFlight;
  if (state.status === "ready" && !opts.force) return Promise.resolve();
  const mine = generation;
  const startedAt = Date.now();
  set({ documents: state.documents, status: state.documents ? state.status : "loading" });
  const run = request<DocumentList>("GET", BASE)
    .then((r) => {
      if (mine !== generation) return;
      loadedAt = Date.now();
      // The person's marks first, so the list is never drawn against marks this device has not caught up with (issue 85).
      syncDocumentsSeen(account, r.documents, r.seen);
      set({ documents: sortDocs(r.documents), status: "ready" });
      // The copy on this device follows the list (src/lib/offline-documents.ts, roadmap F.6).
      void syncSavedDocuments(r.documents, startedAt);
    })
    .catch(async (e: unknown) => {
      if (mine !== generation) return;
      const offline = e instanceof ApiError && e.status === 0;
      // Refused: no longer on the trip. Nothing of its documents stays on this device.
      if (e instanceof ApiError && e.status === 403) void forgetSavedDocuments();
      // A list already on screen stays; with no signal and none on screen, the list kept on this device. The status says which.
      const kept = !state.documents && offline ? await readSavedDocumentList() : null;
      if (mine === generation) set({ documents: state.documents ?? (kept ? sortDocs(kept) : null), status: offline ? "offline" : "failed" });
    })
    .finally(() => {
      if (mine === generation) inFlight = null;
    });
  inFlight = run;
  return run;
}

/** Forget the list (tests; an account change does it by itself). */
export function resetDocuments(): void {
  owner = null;
  generation++;
  inFlight = null;
  loadedAt = 0;
  set(IDLE);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/**
 * The trip's documents for this person, loaded once and shared by every screen that asks (the page, the reader, the Home row). Asks
 * only for a traveler or an owner: for a follower, a traveler previewing the family view, or nobody signed in it stays `idle`.
 */
export function useDocuments(): DocumentsState & { reload: () => Promise<void> } {
  const people = useOptionalPeople();
  const enabled = !!people?.isTraveler;
  const account = people?.myId ?? null;
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (enabled) void loadDocuments(account);
  }, [enabled, account]);
  // Back online, or the app back in front: a list that could not load is asked again, so "It shows here once you're back online"
  // holds without leaving the page (F.8). A list already loaded is asked again only once it is old (DOCUMENTS_STALE_MS); the reader
  // asks again for itself.
  useEffect(() => {
    if (!enabled) return;
    const again = () => {
      if (document.visibilityState !== "visible" || owner !== account) return;
      const old = state.status === "ready" && Date.now() - loadedAt >= DOCUMENTS_STALE_MS;
      if (state.status === "offline" || state.status === "failed" || old) void loadDocuments(account, { force: true });
    };
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [enabled, account]);
  const reload = () => (enabled ? loadDocuments(account, { force: true }) : Promise.resolve());
  if (!enabled) return { ...IDLE, reload };
  // Before the first load starts (or another account's list is still held): loading, never another person's list.
  return owner === account && current.status !== "idle" ? { ...current, reload } : { documents: null, status: "loading", reload };
}

// ---------- the writes ----------

/**
 * Why a write did not happen, for the form to say in F.2's words (`problemWordKey`): one of the Worker's refusals (`code`), or
 * `offline` (nothing was sent, or it could not reach the server), `too_many` (the upload rate limit), `not_set_up` (the trip has no
 * file storage), `changed` (someone else changed it meanwhile: 409), `forbidden`, `not_found`, `failed` (anything else), `stopped`
 * (the caller's `signal` stopped it: nothing more is sent).
 */
export type DocumentProblem = DocumentRefusal | "offline" | "too_many" | "not_set_up" | "changed" | "forbidden" | "not_found" | "failed" | "stopped";
export type DocumentResult<T> = { ok: true; value: T } | { ok: false; problem: DocumentProblem };

/** The catalogue key under `t.documents.problem` for a problem. Titles are checked by the form before sending (`missingTitles`). */
export function problemWordKey(p: DocumentProblem): keyof Catalog["documents"]["problem"] {
  switch (p) {
    case "type":
    case "not_pdf":
    case "empty":
      return "notPdf";
    case "too_large":
      return "tooBig";
    case "titles":
      return "titleMissingOne";
    case "audience":
      return "noPeople";
    case "offline":
      return "offline";
    case "too_many":
      return "tooMany";
    case "not_set_up":
      return "notSetUp";
    case "changed":
      return "changed";
    default:
      return "failed";
  }
}

/** A failed request as a problem. */
export function problemOf(e: unknown): DocumentProblem {
  if (!(e instanceof ApiError)) return "failed";
  if (e.code && (DOCUMENT_REFUSALS as readonly string[]).includes(e.code)) return e.code as DocumentRefusal;
  if (e.status === 0) return "offline";
  if (e.status === 413) return "too_large";
  if (e.status === 429) return "too_many";
  if (e.status === 503) return "not_set_up";
  if (e.status === 409) return "changed";
  if (e.status === 403) return "forbidden";
  if (e.status === 404) return "not_found";
  return "failed";
}

const offlineNow = () => typeof navigator !== "undefined" && navigator.onLine === false;

async function send<T>(method: string, url: string, opts: { json?: unknown; file?: Blob; signal?: AbortSignal }): Promise<DocumentResult<T>> {
  if (opts.signal?.aborted) return { ok: false, problem: "stopped" };
  if (offlineNow()) return { ok: false, problem: "offline" };
  try {
    const headers = { ...writeHeaders(newWriteId()), ...(opts.file ? { "content-type": DOCUMENT_TYPE } : {}) };
    const value = await request<T>(method, url, { json: opts.json, raw: opts.file, headers, signal: opts.signal, ...(opts.file ? { timeoutMs: UPLOAD_TIMEOUT_MS } : {}) });
    return { ok: true, value };
  } catch (e) {
    // Stopped by the person (the form's Cancel): not a problem to say. An upload cut off mid-way is never stored; a staged one is
    // removed by the Worker's timer (F.1).
    if (opts.signal?.aborted) return { ok: false, problem: "stopped" };
    return { ok: false, problem: problemOf(e) };
  }
}

export interface NewDocument {
  /** A PDF per language; at least one. The first sent is `first` when it has a file, else the first of the trip's languages that has one. */
  files: Partial<Record<Lang, Blob>>;
  /** A title for each of the trip's languages. */
  titles: DocumentTitles;
  audience?: DocumentAudience;
  topic?: DocumentTopic;
  first?: Lang;
  /** Stops the upload (the form's Cancel): the request in flight is cut off and no later file is sent. */
  signal?: AbortSignal;
  /** Told as each language's file is stored (the first with the document), so a stop can say what was already added. */
  onStored?: (doc: TripDocument, lang: Lang) => void;
}

/**
 * Add a document: its first file with the document, then each other language's file as a request of its own. When a later file
 * fails, the document stands with what was sent and `failed` names the languages left out (F.2: "Added in {a}. The {b} file didn't
 * upload"); the problem is that file's. Refused before sending when a title is missing or no file is given (`titles`, `query`).
 */
export async function addDocument(input: NewDocument): Promise<DocumentResult<{ doc: TripDocument; failed: { lang: Lang; problem: DocumentProblem }[] }>> {
  const tripLangs = tripSettings().languages;
  const withFile = [...tripLangs, ...LANGS].filter((l, i, all) => all.indexOf(l) === i && input.files[l]);
  const first = input.first && input.files[input.first] ? input.first : withFile[0];
  if (!first) return { ok: false, problem: "query" };
  const add = { lang: first, titles: input.titles, audience: input.audience, topic: input.topic ?? null };
  if (missingTitles(input.titles, tripLangs).length) return { ok: false, problem: "titles" };
  if (!DocumentAddSchema.safeParse(add).success) return { ok: false, problem: "query" };
  const made = await send<TripDocument>("POST", `${BASE}?${documentAddQuery(add)}`, { file: input.files[first], signal: input.signal });
  if (!made.ok) return made;
  let doc = made.value;
  upsert(doc);
  input.onStored?.(doc, first);
  const failed: { lang: Lang; problem: DocumentProblem }[] = [];
  for (const l of withFile.filter((x) => x !== first)) {
    const r = await putDocumentFile(doc.id, l, input.files[l]!, undefined, { signal: input.signal });
    if (r.ok) {
      doc = r.value;
      input.onStored?.(doc, l);
    } else failed.push({ lang: l, problem: r.problem });
  }
  return { ok: true, value: { doc, failed } };
}

/** Add or replace one language's file (its version goes up). `title` is needed only for a language the document has no title in yet. */
export async function putDocumentFile(id: string, lang: Lang, file: Blob, title?: string, opts: { signal?: AbortSignal; note?: string } = {}): Promise<DocumentResult<TripDocument>> {
  if (title !== undefined && !DocumentTitleSchema.safeParse(title).success) return { ok: false, problem: "titles" };
  // "What changed?" (R.11), as one line: none sent clears the document's line.
  const note = opts.note?.replace(/\s+/g, " ").trim();
  if (note && !DocumentNoteSchema.safeParse(note).success) return { ok: false, problem: "note" };
  const q = new URLSearchParams({ ...(title === undefined ? {} : { title }), ...(note ? { note } : {}) });
  const r = await send<TripDocument>("PUT", `${BASE}/${enc(id)}/files/${lang}${q.size ? `?${q}` : ""}`, { file, signal: opts.signal });
  if (r.ok) upsert(r.value);
  return r;
}

/** Change titles (merged by language), who it is for, or its Prepare topic. */
export async function changeDocument(id: string, change: DocumentChange, opts: { signal?: AbortSignal } = {}): Promise<DocumentResult<TripDocument>> {
  const parsed = DocumentChangeSchema.safeParse(change);
  if (!parsed.success) return { ok: false, problem: parsed.error.issues.some((i) => i.path[0] === "audience") ? "audience" : "titles" };
  const r = await send<TripDocument>("PATCH", `${BASE}/${enc(id)}`, { json: parsed.data, signal: opts.signal });
  if (r.ok) upsert(r.value);
  return r;
}

/** Owners: the order everyone sees, as every listed document's id. `changed` when the list moved meanwhile (reload it). */
export async function reorderDocuments(ids: string[]): Promise<DocumentResult<string[]>> {
  if (!DocumentOrderSchema.safeParse({ ids }).success) return { ok: false, problem: "query" };
  const r = await send<{ ids: string[] }>("PUT", `${BASE}/order`, { json: { ids } });
  if (!r.ok) return r;
  // The Worker answers the order it stored, which is the one sent.
  const at = new Map(ids.map((id, i) => [id, i]));
  edit((docs) => sortDocs(docs.map((d) => (at.has(d.id) ? { ...d, position: at.get(d.id)! } : d))));
  return { ok: true, value: ids };
}

/** Owners: remove a document for everyone (no undo: F.1 has no route to bring one back). */
export async function removeDocument(id: string): Promise<DocumentResult<true>> {
  const r = await send<{ ok: true }>("DELETE", `${BASE}/${enc(id)}`, {});
  if (!r.ok) return r;
  edit((docs) => docs.filter((d) => d.id !== id));
  return { ok: true, value: true };
}

// ---------- new since your last visit (kept for the person on the server; this device holds a copy for when there is no signal) ----------

/**
 * The marks are the person's, not the device's (issue 85): the Worker keeps them (`DocumentsSeen`, src/shared/trip-documents.ts) and
 * sends them with the list. This device keeps a copy per account, so the marks show at once and with no signal. Each time the list
 * loads the two are merged, each mark taking its later value, and whatever this device had that the server did not is sent. A mark
 * made here is written to the copy and sent at once; one that could not be sent goes with the next list.
 */
export type { DocumentsSeen };
export type DocumentNews = "new" | "newVersion" | null;

const EMPTY_SEEN: DocumentsSeen = { visit: null, opened: {} };
const EPOCH = new Date(0).toISOString();
const seenKey = (account: string) => `${tripSettings().storagePrefix}.documents.seen.${account}`;
const seenCache = new Map<string, DocumentsSeen>();
const seenListeners = new Set<() => void>();

/** The document's newest time: when it was added, or when a file of it was last replaced. */
const newestOf = (doc: TripDocument): string => {
  const replaced = documentReplacedAt(doc);
  return replaced && replaced > doc.createdAt ? replaced : doc.createdAt;
};
const later = (a: string | null | undefined, b: string | null | undefined): string | null => (!a ? (b ?? null) : !b ? a : a > b ? a : b);

/** A stored copy as marks: anything that is not the shape is left out (a copy from before the marks were per language holds none). */
function seenFrom(raw: unknown): DocumentsSeen {
  if (!raw || typeof raw !== "object") return EMPTY_SEEN;
  const { visit, opened } = raw as { visit?: unknown; opened?: unknown };
  const out: DocumentsSeen = { visit: typeof visit === "string" ? visit : null, opened: {} };
  if (opened && typeof opened === "object")
    for (const [id, langs] of Object.entries(opened)) {
      if (!langs || typeof langs !== "object") continue;
      const kept = Object.fromEntries(Object.entries(langs).filter(([l, at]) => (LANGS as readonly string[]).includes(l) && typeof at === "string"));
      if (Object.keys(kept).length) out.opened[id] = kept;
    }
  return out;
}

/** Both sets of marks, each mark at its later value. */
function mergeSeen(a: DocumentsSeen, b: DocumentsSeen): DocumentsSeen {
  const opened: DocumentsSeen["opened"] = {};
  for (const src of [a.opened, b.opened])
    for (const [id, langs] of Object.entries(src)) for (const [l, at] of Object.entries(langs)) opened[id] = { ...opened[id], [l]: later(opened[id]?.[l as Lang], at)! };
  return { visit: later(a.visit, b.visit), opened };
}

/** What `mine` holds that `theirs` does not, as the request that records it; null when there is nothing. */
function seenAhead(mine: DocumentsSeen, theirs: DocumentsSeen): DocumentSeenChange | null {
  const opened: NonNullable<DocumentSeenChange["opened"]> = [];
  for (const [id, langs] of Object.entries(mine.opened))
    for (const [l, at] of Object.entries(langs)) if (at > (theirs.opened[id]?.[l as Lang] ?? "")) opened.push({ id, lang: l as Lang, at });
  const visit = mine.visit && mine.visit > (theirs.visit ?? "") ? mine.visit : undefined;
  if (!visit && !opened.length) return null;
  return { ...(visit ? { visit } : {}), ...(opened.length ? { opened: opened.slice(0, DOCUMENT_SEEN_MAX) } : {}) };
}

export function readDocumentsSeen(account: string | null | undefined): DocumentsSeen {
  if (!account) return EMPTY_SEEN;
  const cached = seenCache.get(account);
  if (cached) return cached;
  let seen = EMPTY_SEEN;
  try {
    seen = seenFrom(JSON.parse(localStorage.getItem(seenKey(account)) ?? "null"));
  } catch {
    // Unreadable or no storage: nothing is marked new.
  }
  seenCache.set(account, seen);
  return seen;
}

function writeSeen(account: string, seen: DocumentsSeen) {
  seenCache.set(account, seen);
  try {
    localStorage.setItem(seenKey(account), JSON.stringify(seen));
  } catch {
    // Private mode or storage refused: this visit is remembered until the app is closed.
  }
  for (const l of seenListeners) l();
}

/** Tell the server. Never waited for and never an error on screen: what did not arrive goes with the next list (`syncDocumentsSeen`). */
function sendSeen(change: DocumentSeenChange | null): void {
  if (!change || offlineNow()) return;
  void request("PUT", `${BASE}/seen`, { json: change }).catch(() => {});
}

/**
 * The list just loaded for `account`, with the server's marks: this device's copy takes whatever the server had that it did not, and
 * the server is sent whatever this device had that it did not (marks made with no signal, or on a device that held them before they
 * were kept for the person). Marks of documents no longer listed are dropped from the copy.
 */
export function syncDocumentsSeen(account: string | null | undefined, docs: readonly TripDocument[], server: DocumentsSeen | undefined): void {
  if (!account || !server) return;
  const local = readDocumentsSeen(account);
  const listed = new Set(docs.map((d) => d.id));
  const mine: DocumentsSeen = { visit: local.visit, opened: Object.fromEntries(Object.entries(local.opened).filter(([id]) => listed.has(id))) };
  const merged = mergeSeen(mine, seenFrom(server));
  if (JSON.stringify(merged) !== JSON.stringify(local)) writeSeen(account, merged);
  sendSeen(seenAhead(mine, seenFrom(server)));
}

/**
 * Record a visit to Documents that showed `docs`. Opened marks of documents no longer listed are dropped; the others are kept, so a
 * file replaced after someone read it stays marked "New version" until they open the new one, however many times they pass the list.
 */
export function markDocumentsVisited(account: string | null | undefined, docs: readonly TripDocument[]): void {
  if (!account) return;
  const before = readDocumentsSeen(account);
  const visit = later(before.visit, docs.reduce<string | null>((at, d) => later(at, newestOf(d)), null) ?? EPOCH)!;
  const listed = new Set(docs.map((d) => d.id));
  const opened = Object.fromEntries(Object.entries(before.opened).filter(([id]) => listed.has(id)));
  if (visit === before.visit && Object.keys(opened).length === Object.keys(before.opened).length) return;
  writeSeen(account, { visit, opened });
  if (visit !== before.visit) sendSeen({ visit });
}

/**
 * Record that this person opened one file of a document: the file that was on screen, named by its language and its `updatedAt`
 * (the reader calls it with what it drew, never with the list's newest, which may be a version they have not seen).
 */
export function markDocumentOpened(account: string | null | undefined, id: string, lang: Lang, at: string): void {
  if (!account) return;
  const before = readDocumentsSeen(account);
  if ((before.opened[id]?.[lang] ?? "") >= at) return;
  writeSeen(account, { ...before, opened: { ...before.opened, [id]: { ...before.opened[id], [lang]: at } } });
  sendSeen({ opened: [{ id, lang, at }] });
}

/** This file (a language's, at the version `at` names) replaced the one this person opened before, in the same language. */
export function fileReplacedSinceOpened(seen: DocumentsSeen, id: string, lang: Lang, at: string): boolean {
  const opened = seen.opened[id]?.[lang];
  return !!opened && opened < at;
}

/**
 * For a document this person has opened: "New version" while a file they opened (in the language they opened it in) has been replaced
 * since, until they open the new one; null otherwise. For one they never opened: "New" when it was added since their last visit to the
 * list, "New version" when a file of it was replaced since, and null on a first visit.
 */
export function documentNews(doc: TripDocument, seen: DocumentsSeen): DocumentNews {
  const opened = seen.opened[doc.id];
  if (opened && Object.keys(opened).length) return doc.languages.some((l) => l.file && fileReplacedSinceOpened(seen, doc.id, l.lang, l.file.updatedAt)) ? "newVersion" : null;
  if (!seen.visit) return null;
  if (doc.createdAt > seen.visit) return "new";
  const replaced = documentReplacedAt(doc);
  return replaced && replaced > seen.visit ? "newVersion" : null;
}

/** How many documents are new and how many have a new version (the Home row's change line). */
export function countDocumentNews(docs: readonly TripDocument[] | null | undefined, seen: DocumentsSeen): { added: number; updated: number } {
  let added = 0;
  let updated = 0;
  for (const d of docs ?? []) {
    const n = documentNews(d, seen);
    if (n === "new") added++;
    else if (n === "newVersion") updated++;
  }
  return { added, updated };
}

const subscribeSeen = (l: () => void) => {
  seenListeners.add(l);
  return () => void seenListeners.delete(l);
};

/** This person's marks, live (the Home row, More): changes when a visit or an opening is recorded. */
export function useDocumentsSeen(): DocumentsSeen {
  const account = useOptionalPeople()?.myId ?? null;
  return useSyncExternalStore(subscribeSeen, () => readDocumentsSeen(account));
}

/**
 * The Documents page: the marks as they were when the list was first on screen (so "New" stays for this visit; the person's marks
 * come with the list, so not before it), with documents opened meanwhile cleared, and this visit recorded once the list is shown
 * (again whenever it changes while the page is open).
 */
export function useDocumentsVisit(docs: readonly TripDocument[] | null): DocumentsSeen {
  const account = useOptionalPeople()?.myId ?? null;
  const live = useDocumentsSeen();
  const before = useRef<{ account: string | null; visit: string | null } | null>(null);
  if (before.current && before.current.account !== account) before.current = null;
  if (!before.current && docs) before.current = { account, visit: readDocumentsSeen(account).visit };
  useEffect(() => {
    if (docs) markDocumentsVisited(account, docs);
  }, [account, docs]);
  return { visit: before.current ? before.current.visit : live.visit, opened: live.opened };
}

/** Forget the cached marks (tests). */
export function resetDocumentsSeen(): void {
  seenCache.clear();
}
