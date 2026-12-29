/**
 * Fetching one version of one language's file of a trip document for the reader (roadmap F.5), with the download's progress, and
 * its copy on this device (roadmap F.6, src/lib/offline-documents.ts).
 *
 *   const r = await fetchDocumentFile(file.url, { keep: people.isTraveler, onProgress: (done, total) => …, signal })
 *   r.ok ? r.bytes : r.problem     // r.savedAt: shown from the copy saved then (no signal); problem "gone": removed, replaced or not
 *                                  // for this person (404); "offline": no signal and no copy here; "failed"
 *
 * The address carries the version (`documentFileUrl`), and the server serves only the current one, so a 404 also means "a newer
 * version exists": the reader reloads the list and opens that. A file fetched with `keep` is kept for reading with no signal (the
 * first time a document is opened); a 404 deletes the copy. With no signal, or when the server fails, the copy is read instead.
 *
 * The bytes are read into memory here, once, and handed on as an ArrayBuffer, never as a Blob to read later: WebKit reads a blob
 * through its network process, which fails with no network ("NotReadableError").
 */
import { dropSavedDocumentFile, keepDocumentFile, readSavedDocumentFile } from "./offline-documents";

export type DocumentFileProblem = "gone" | "offline" | "failed";
export type DocumentFileResult = { ok: true; bytes: ArrayBuffer; savedAt?: string | null } | { ok: false; problem: DocumentFileProblem };

const offlineNow = () => typeof navigator !== "undefined" && navigator.onLine === false;

/** Read a response's body into memory, telling `onProgress` how far it has got when the size is known. */
async function readWithProgress(r: Response, onProgress?: (done: number, total: number) => void): Promise<ArrayBuffer> {
  const total = Number(r.headers.get("content-length") ?? 0);
  if (!r.body || !total || !onProgress) return r.arrayBuffer();
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let done = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    parts.push(chunk.value);
    done += chunk.value.byteLength;
    onProgress(Math.min(done, total), total);
  }
  const all = new Uint8Array(done);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return all.buffer;
}

/** The copy on this device, as a result; `problem` when there is none. */
async function fromCopy(url: string, problem: DocumentFileProblem): Promise<DocumentFileResult> {
  const copy = await readSavedDocumentFile(url);
  return copy ? { ok: true, bytes: copy.bytes, savedAt: copy.savedAt } : { ok: false, problem };
}

export async function fetchDocumentFile(
  url: string,
  opts: { keep?: boolean; onProgress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
): Promise<DocumentFileResult> {
  const { keep = false, onProgress, signal } = opts;
  if (offlineNow()) return fromCopy(url, "offline");
  const startedAt = Date.now();
  let r: Response;
  try {
    r = await fetch(url, { credentials: "same-origin", signal });
  } catch {
    return signal?.aborted ? { ok: false, problem: "failed" } : fromCopy(url, "offline");
  }
  if (r.status === 404 || r.status === 403) {
    // Removed, replaced, or no longer for this person: the copy goes too.
    await dropSavedDocumentFile(url);
    return { ok: false, problem: "gone" };
  }
  if (!r.ok) return fromCopy(url, "failed");
  let bytes: ArrayBuffer;
  try {
    bytes = await readWithProgress(r, onProgress);
  } catch {
    return signal?.aborted ? { ok: false, problem: "failed" } : fromCopy(url, "offline");
  }
  if (keep) await keepDocumentFile(url, bytes, startedAt);
  return { ok: true, bytes };
}
