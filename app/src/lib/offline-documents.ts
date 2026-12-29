/**
 * Trip documents with no signal (roadmap F.6): the documents' group of the offline copy, in a private cache of its own
 * (`DOCUMENTS_CACHE`, src/lib/offline.ts).
 *
 *   await keepDocumentFile(url, bytes, startedAt)  // the reader, the first time a file is opened (travelers only)
 *   await readSavedDocumentFile(url)                // { bytes, savedAt } | null: the reader with no signal
 *   await syncSavedDocuments(docs, startedAt)       // each time the list loads: keep the list; a replaced version takes the old
 *                                                   // one's place; a removed or no-longer-yours document's copy is deleted
 *   await readSavedDocumentList()                   // the list as last kept, for the Documents page and the reader offline
 *   savedDocumentUrls()                             // which files are on this device (null until looked at): useSavedDocuments
 *
 * Keyed by the address of each version of each language's file (`/api/trip/documents/<id>/files/<lang>/v/<version>`), so a new
 * version is a new key and the old one is deleted on the next sync. The list is kept under the list's own address.
 *
 * The server answers bytes `private, no-cache`: this copy is the app's to keep and to clear. Sign-out and an account change clear it
 * with the private plan (clearPrivateOfflineData, which also covers a family member signing in on this device); the list refused
 * (403: no longer on the trip) clears it too. Nothing is kept for a follower: only a traveler's reader and a traveler's Save for
 * offline write here. Every write here obeys the shared clean-up time (clearedSince), read before and after the write, as the
 * private plan's do, so a sign-out in another tab is never undone by an answer that was on its way.
 */
import type { DocumentList, TripDocument } from "@/shared/trip-documents";
import { clearedSince, DOCUMENTS_CACHE, DOCUMENTS_LIST_URL, onOfflineCachesChanged, SAVED_AT_HEADER, withSavedAt } from "./offline";

const FILE_PATH = /^\/api\/trip\/documents\/([^/]+)\/files\/([^/]+)\/v\/(\d+)$/;
const hasCaches = () => typeof caches !== "undefined";
const pathOf = (url: string) => new URL(url, window.location.origin).pathname;

// ---------- which files are on this device ----------

let saved: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();
function setSaved(next: ReadonlySet<string> | null) {
  saved = next;
  for (const l of listeners) l();
}

/** The file addresses kept on this device (paths), or null until the cache has been looked at (or there is none). */
export const savedDocumentUrls = (): ReadonlySet<string> | null => saved;

export function subscribeSavedDocuments(l: () => void): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Look at the cache again (after a write, a sync, a clean-up). */
export async function refreshSavedDocuments(): Promise<void> {
  if (!hasCaches()) return;
  try {
    if (!(await caches.has(DOCUMENTS_CACHE))) return setSaved(new Set());
    const keys = await (await caches.open(DOCUMENTS_CACHE)).keys();
    setSaved(new Set(keys.map((k) => pathOf(k.url)).filter((p) => FILE_PATH.test(p))));
  } catch {
    setSaved(null);
  }
}

// A save, a clean-up or "Remove offline copy" in this tab: look again.
onOfflineCachesChanged(() => void refreshSavedDocuments());

// ---------- writes, each guarded by the clean-up time ----------

/** Put one answer in the cache unless an account clean-up happened since `startedAt` (and take it out if one lands meanwhile). */
async function keep(url: string, r: Response, startedAt: number): Promise<boolean> {
  if (!hasCaches() || (await clearedSince(startedAt))) return false;
  const cache = await caches.open(DOCUMENTS_CACHE);
  await cache.put(url, withSavedAt(r));
  if (await clearedSince(startedAt)) {
    await cache.delete(url).catch(() => false);
    return false;
  }
  return true;
}

/** Keep a file just opened (the reader; travelers only). Never throws: a full disk only means no offline copy. */
export async function keepDocumentFile(url: string, bytes: ArrayBuffer, startedAt: number): Promise<void> {
  try {
    if (await keep(url, new Response(bytes, { headers: { "content-type": "application/pdf" } }), startedAt)) await refreshSavedDocuments();
  } catch {
    // Storage full or refused: the reader still shows the file.
  }
}

/** The kept copy of a file, and when it was saved; null when this device has none. */
export async function readSavedDocumentFile(url: string): Promise<{ bytes: ArrayBuffer; savedAt: string | null } | null> {
  if (!hasCaches()) return null;
  try {
    if (!(await caches.has(DOCUMENTS_CACHE))) return null;
    const r = await (await caches.open(DOCUMENTS_CACHE)).match(url);
    if (!r) return null;
    // The bytes, read now (src/lib/document-file.ts says why never a Blob).
    return { bytes: await r.arrayBuffer(), savedAt: r.headers.get(SAVED_AT_HEADER) };
  } catch {
    return null;
  }
}

/** Delete one file's copy (the server said it is gone: removed, replaced, or not for this person). */
export async function dropSavedDocumentFile(url: string): Promise<void> {
  if (!hasCaches() || !(await caches.has(DOCUMENTS_CACHE))) return;
  await (await caches.open(DOCUMENTS_CACHE)).delete(url).catch(() => false);
  await refreshSavedDocuments();
}

/** The list as last kept, so the Documents page and the reader work with no signal. */
export async function readSavedDocumentList(): Promise<TripDocument[] | null> {
  if (!hasCaches()) return null;
  try {
    if (!(await caches.has(DOCUMENTS_CACHE))) return null;
    const r = await (await caches.open(DOCUMENTS_CACHE)).match(DOCUMENTS_LIST_URL);
    return r ? ((await r.json()) as DocumentList).documents : null;
  } catch {
    return null;
  }
}

/** Forget every document kept on this device (the list was refused: this person is no longer on the trip). */
export async function forgetSavedDocuments(): Promise<void> {
  if (!hasCaches()) return;
  await caches.delete(DOCUMENTS_CACHE).catch(() => false);
  setSaved(new Set());
}

/** The current file of each document and language: `<id>/<lang>` (as in the address) → its address. */
function currentFiles(docs: readonly TripDocument[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of docs) for (const l of d.languages) if (l.file) out.set(`${encodeURIComponent(d.id)}/${l.lang}`, l.file.url);
  return out;
}

let chain: Promise<void> = Promise.resolve();

/**
 * Bring the kept copy in line with the list this person was just given (`startedAt`: when the list was asked for). The list is kept.
 * A file kept at an older version is replaced by the current one (fetched now; the old copy is deleted either way, since the server
 * no longer serves it); a file whose document or language is no longer listed is deleted. One sync at a time.
 */
export function syncSavedDocuments(docs: readonly TripDocument[], startedAt: number): Promise<void> {
  const run = chain.then(async () => {
    if (!hasCaches()) return;
    const listed = await keep(DOCUMENTS_LIST_URL, new Response(JSON.stringify({ documents: [...docs] } satisfies DocumentList), { headers: { "content-type": "application/json" } }), startedAt);
    if (!listed) return;
    const cache = await caches.open(DOCUMENTS_CACHE);
    const current = currentFiles(docs);
    const replace = new Set<string>();
    for (const req of await cache.keys()) {
      const path = pathOf(req.url);
      if (path === DOCUMENTS_LIST_URL) continue;
      const m = FILE_PATH.exec(path);
      const now = m ? current.get(`${m[1]}/${m[2]}`) : undefined;
      if (now === path) continue;
      await cache.delete(req);
      if (now) replace.add(now);
    }
    for (const url of replace) {
      try {
        const r = await fetch(url, { credentials: "same-origin", cache: "no-store" });
        if (r.ok) await keep(url, r, startedAt);
        else await r.body?.cancel().catch(() => {});
      } catch {
        // No signal now: the next sync tries again (the reader keeps it when it is opened).
      }
    }
    await refreshSavedDocuments();
  });
  chain = run.catch(() => {});
  return chain;
}

/** Forget what was looked at (tests). */
export function resetSavedDocuments(): void {
  saved = null;
  chain = Promise.resolve();
}
