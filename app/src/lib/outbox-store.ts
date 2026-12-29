import { tripSettings } from "@/shared/trip-settings";
/**
 * Durable storage for this phone's queues: the offline spend outbox (spends entered without a connection) and,
 * under its own key, the general write queue (lib/write-queue.ts). Every function takes the queue's name last
 * (default "expense").
 *
 *   await saveOutbox(email, ops)      // resolves only once the browser has committed the write
 *   const ops = await loadOutbox(email)
 *   await updateOutbox(email, (ops) => next)  // atomic read-modify-write (safe across tabs)
 *   await deleteOutbox(email)         // on sign-out
 *
 * IndexedDB, one record per account, replaced in a single transaction, so a crash or a full disk
 * never leaves half a queue. Falls back to localStorage when IndexedDB is absent. If IndexedDB exists
 * but cannot be opened for an update, the write fails rather than risk missing a queue stored there.
 * An outbox saved in localStorage by an older version moves to IndexedDB on first read.
 *
 * WebKit can drop the connection after the app was in the background ("Connection to Indexed Database
 * server lost"): every IndexedDB call reopens the database once and tries again before giving up.
 */
import { clientLog } from "@/lib/log";
const DB_NAME = tripSettings().storagePrefix;
const STORE = "outbox";
/**
 * Which queue: "expense" (the spend outbox, people-sync.ts) or "writes" (every other queued write, write-queue.ts).
 * Each is stored per account under its own key, so one can never read or overwrite the other.
 */
export type QueueName = "expense" | "writes";
const lsKey = (email: string, queue: QueueName = "expense") =>
  queue === "expense" ? `${tripSettings().storagePrefix}:expense-outbox:v2:${encodeURIComponent(norm(email))}` : `${tripSettings().storagePrefix}:write-queue:v1:${encodeURIComponent(norm(email))}`;
const norm = (email: string) => email.trim().toLowerCase();
/** The IndexedDB key: the spend outbox keeps the bare email it always used. */
const idbKey = (email: string, queue: QueueName = "expense") => (queue === "expense" ? norm(email) : `writes:${norm(email)}`);

let dbPromise: Promise<IDBDatabase> | null = null;
/** The connection dbPromise resolved to, so a stale connection's close never forgets a newer one. */
let currentDb: IDBDatabase | null = null;
/** Forget `db` as the cached connection, if it still is (the next call then opens a fresh one). */
function forget(db: IDBDatabase) {
  if (currentDb !== db) return;
  currentDb = null;
  dbPromise = null;
}

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB unavailable"));
  if (dbPromise) return dbPromise;
  const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      // Another tab upgrading, or the browser closing it: reopen next time.
      db.onversionchange = () => {
        db.close();
        forget(db);
      };
      db.onclose = () => forget(db);
      if (dbPromise === opening) currentDb = db;
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
  }).catch((e) => {
    if (dbPromise === opening) dbPromise = null;
    throw e;
  });
  dbPromise = opening;
  return opening;
}

/** The caller's own error (from an update function), passed through without a retry. */
class CallerError {
  constructor(readonly error: unknown) {}
}

/** Close a failed connection and stop caching it (unless another call already replaced it). */
function dropDb(db?: IDBDatabase) {
  if (!db) return; // the open itself failed: openDb already forgot it
  try {
    db.close();
  } catch {
    // already closed
  }
  forget(db);
}

/**
 * Run `attempt` against the database; on a storage failure (a lost connection, a failed open or
 * transaction), reopen once and try again. Safe even if a failed transaction did commit: an update
 * re-applies its function to what's stored then, and a write keeps its revision.
 */
async function withDb<T>(attempt: (db: IDBDatabase) => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    let db: IDBDatabase | undefined;
    try {
      db = await openDb();
      return await attempt(db);
    } catch (e) {
      if (e instanceof CallerError) throw e.error;
      if (tries >= 1) throw e;
      clientLog.warn("client.storage_failed", { store: "outbox", op: "reopen" }, { err: e });
      dropDb(db);
    }
  }
}

/** Run one request in its own transaction; resolve with its result once the transaction commits. */
function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return withDb(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode, { durability: "strict" });
        const req = run(t.objectStore(STORE));
        t.oncomplete = () => resolve(req.result);
        t.onerror = () => reject(t.error ?? req.error ?? new Error("IndexedDB write failed"));
        t.onabort = () => reject(t.error ?? new Error("IndexedDB write aborted"));
      }),
  );
}

const idbAvailable = () => openDb().then(() => true, () => false);

function lsRead<T>(email: string, queue: QueueName = "expense"): T[] | null {
  try {
    const raw = localStorage.getItem(lsKey(email, queue));
    return raw ? (JSON.parse(raw) as T[]) : null;
  } catch {
    return null;
  }
}

/**
 * Flushes must see the authoritative queue; a read failure must not replay a stale fallback copy.
 * Rejects (after one reconnect) when IndexedDB exists but can't be read.
 */
export async function loadOutboxStrict<T>(email: string, queue: QueueName = "expense"): Promise<T[]> {
  const readLocal = () => {
    const raw = localStorage.getItem(lsKey(email, queue));
    return raw ? (JSON.parse(raw) as T[]) : [];
  };
  if (typeof indexedDB === "undefined") return readLocal();
  const stored = await tx<T[] | undefined>("readonly", (s) => s.get(idbKey(email, queue)));
  return stored ?? readLocal();
}

/** This account's queued operations, oldest first. Never throws: an unreadable store reads as empty. */
export async function loadOutbox<T>(email: string): Promise<T[]> {
  return (await loadOutboxState<T>(email)).ops;
}

/**
 * Like loadOutbox, and says whether IndexedDB exists but couldn't be read (`degraded`): then `ops` is
 * only a fallback copy and may not be the queue a flush would send.
 */
export async function loadOutboxState<T>(email: string, queue: QueueName = "expense"): Promise<{ ops: T[]; degraded: boolean }> {
  if (typeof indexedDB === "undefined") return { ops: lsRead<T>(email, queue) ?? [], degraded: false };
  try {
    return { ops: await loadFromIdb<T>(email, queue), degraded: false };
  } catch {
    return { ops: lsRead<T>(email, queue) ?? [], degraded: true };
  }
}

async function loadFromIdb<T>(email: string, queue: QueueName): Promise<T[]> {
  const stored = await tx<T[] | undefined>("readonly", (s) => s.get(idbKey(email, queue)));
  if (stored) return stored;
  const legacy = lsRead<T>(email, queue);
  if (legacy?.length) {
    try {
      await saveOutbox(email, legacy, queue);
      localStorage.removeItem(lsKey(email, queue));
    } catch {
      // Still the legacy copy: with no IndexedDB record, it's the queue a flush reads too.
    }
  }
  return legacy ?? [];
}

/** Replace this account's queue. Rejects if the browser didn't durably accept it (e.g. storage full). */
export async function saveOutbox<T>(email: string, ops: T[], queue: QueueName = "expense"): Promise<void> {
  if (!(await idbAvailable())) {
    if (ops.length) localStorage.setItem(lsKey(email, queue), JSON.stringify(ops));
    else localStorage.removeItem(lsKey(email, queue));
    return;
  }
  // An empty record prevents a stale legacy localStorage copy from resurfacing after cleanup.
  await tx<unknown>("readwrite", (s) => s.put(ops, idbKey(email, queue)) as IDBRequest<unknown>);
}

/**
 * Read-modify-write this account's queue atomically: in one IndexedDB readwrite transaction, so two tabs
 * can't overwrite each other's changes. Resolves with the stored queue once committed; if `f` throws, nothing
 * is written and it rejects with that error.
 */
export async function updateOutbox<T>(email: string, f: (ops: T[]) => T[], queue: QueueName = "expense"): Promise<T[]> {
  // If IndexedDB exists but cannot be opened, a localStorage fallback could miss an older
  // IndexedDB queue and let it replay after a newer direct write. Fail the write instead.
  if (typeof indexedDB === "undefined") {
    const next = f(lsRead<T>(email, queue) ?? []);
    if (next.length) localStorage.setItem(lsKey(email, queue), JSON.stringify(next));
    else localStorage.removeItem(lsKey(email, queue));
    return next;
  }
  let usedLegacy = false;
  const next = await withDb((db) => new Promise<T[]>((resolve, reject) => {
    usedLegacy = false;
    const t = db.transaction(STORE, "readwrite", { durability: "strict" });
    const store = t.objectStore(STORE);
    let out: T[] = [];
    let failure: unknown;
    const get = store.get(idbKey(email, queue));
    get.onsuccess = () => {
      let current = get.result as T[] | undefined;
      if (!current) {
        current = lsRead<T>(email, queue) ?? [];
        usedLegacy = current.length > 0;
      }
      try {
        out = f(current);
      } catch (e) {
        failure = e;
        t.abort();
        return;
      }
      // Keep an empty record as the authoritative queue for this account.
      store.put(out, idbKey(email, queue));
    };
    t.oncomplete = () => resolve(out);
    const fail = (fallback: string) => reject(failure !== undefined ? new CallerError(failure) : (t.error ?? new Error(fallback)));
    t.onerror = () => fail("IndexedDB write failed");
    t.onabort = () => fail("IndexedDB write aborted");
  }));
  if (usedLegacy) {
    try {
      localStorage.removeItem(lsKey(email, queue));
    } catch {
      // The IndexedDB copy is what's read from now on.
    }
  }
  return next;
}

/** Forget this account's queue everywhere (sign-out or account change). */
export async function deleteOutbox(email: string, queue: QueueName = "expense"): Promise<void> {
  try {
    localStorage.removeItem(lsKey(email, queue));
  } catch {
    // ignore
  }
  if (await idbAvailable()) await tx("readwrite", (s) => s.delete(idbKey(email, queue))).catch(() => {});
}
