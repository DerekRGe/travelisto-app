/**
 * The trip journal.
 *
 *   const j = useJournal({ owner, role, generation, canPost, confirmed });
 *   j.posts, j.waiting            // what's on the server; what this phone hasn't sent yet
 *   await j.add({ trip_date, kind, items, body, travelers_only }, files)
 *
 * A new post goes to IndexedDB first, then is sent. If it can't go now it waits: the phone tries again on a timer
 * (longer each time, or as the server asked), on reconnect, and when the app comes back to the front. Ids are made
 * here, so a resend lands once. The feed is one shared copy per account, refreshed on focus, reconnect, after
 * changes and every minute while visible.
 *
 * A post goes out in two steps, the text then each photo, and each step is remembered. So `published` means the
 * text is already online: discarding it then only stops the unsent photos, and never reads as removing the post.
 * A photo the server refuses doesn't hold up the others. A refused post that never went out can be retried, or
 * taken back into the composer to edit.
 *
 * An unfinished composition is saved per account, photos included: they are shrunk when picked, so they stay small
 * enough to keep. If the phone's storage refuses, the words are kept without the photos and the composer says so.
 *
 * Waiting posts belong to one account. Reads, sends and deletes go by the owner, a change of account stops work in
 * flight, and signing out deletes that account's waiting posts (the sign-out step warns if any).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { viewingAsFamily } from "./view-as";
import { track } from "./track";
import { JOURNAL_OWNER_HEADER, JOURNAL_OWNER_MISMATCH } from "@/shared/journal-owner";
import { ApiError, request, retryable, sessionExpired, notOnTrip, api } from "./people-api";
import { JOURNAL_CAPTION_HEADER, JOURNAL_PHOTO_MAX_BYTES, journalItemsOf, type JournalItem, type JournalKind, type JournalPost, type JournalSeen, type Lang } from "@/shared/api";
import { clientLog } from "@/lib/log";
import { tripSettings } from "@/shared/trip-settings";

export interface JournalDraft {
  trip_date: string;
  kind: JournalKind | null;
  /** What it's about, in order. Read it with journalItemsOf: drafts and waiting posts saved earlier have one `item`. */
  items?: JournalItem[];
  /** @deprecated drafts and waiting posts from before `items`; sent as it is, and the server still takes it */
  item?: JournalItem | null;
  /** May be empty: a post can be photos only. */
  body: string;
  travelers_only: boolean;
  /** The writer's app language, the guess for words too short to tell (translation). */
  lang?: Lang;
}
export interface QueuedPost extends JournalDraft {
  id: string;
  /** Photos for someone else's post (a shared entry): sent to that post, never posted as a new one. */
  target?: string;
  /** Whose post `target` is, for the waiting list. */
  target_author?: string;
  /** The account that wrote it (see ownerKey). */
  owner: string;
  /** Photos still to send. Each is removed once the server has it. */
  photos: JournalQueuedPhoto[];
  /** How many photos already reached the server. */
  sent_photos?: number;
  /** The server has the post's text, so discarding this entry leaves that text online. */
  published?: boolean;
  /** The server refused it (or a photo): retrying as it stands won't help. Its message, in the server's words. */
  refused?: string;
  /** That refusal's HTTP status, for a useful explanation. */
  refused_status?: number;
  /** Written before posts had owners: never shown, never sent, removed on sign-out. */
  quarantined?: true;
}

export interface JournalQueuedPhoto {
  id: string;
  blob: Blob;
  name?: string;
  caption?: string;
}

const MAX_EDGE = 1600;
const id = (prefix: string) => `${prefix}-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** Shrink a photo on the phone, so it can be sent on a poor connection. */
export async function shrinkPhoto(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.82));
    if (blob) return blob;
  } catch {
    // A format this browser can't draw: send the original if the server will take it.
  }
  if (file.size > JOURNAL_PHOTO_MAX_BYTES) throw new Error("too large");
  return file;
}

// ---------- whose work this is ----------
/** Accounts are told apart by email, in lower case. Names are never keys. */
export const ownerKey = (email: string) => email.trim().toLowerCase();

/** Who a piece of journal work belongs to: created while that account was current, valid only while it stays so. */
export interface JournalSession {
  owner: string;
  generation: number;
  epoch: number;
}

let liveGeneration = 0;
/** Bumped whenever the account changes or its local data is forgotten. Older work writes nothing and sends nothing further. */
let epoch = 0;
const inFlight = new Set<AbortController>();
function invalidate() {
  epoch++;
  for (const ac of inFlight) ac.abort();
  stopRetry();
  deliveryState = { state: "idle", retry_at: null, sending: null, version: deliveryState.version + 1 };
  emitDelivery();
  resetFeed();
}

/** The account generation people-session.ts keeps, so a change takes effect at once rather than on the next render. */
export const journalGeneration = () => liveGeneration;
export function setJournalGeneration(generation: number) {
  if (generation === liveGeneration) return;
  liveGeneration = generation;
  invalidate();
}

/** A session for this account now, or null: nobody confirmed, not a traveler, a "View as family" preview, or an old render. */
export function journalSession(input: { owner?: string | null; role?: string | null; generation?: number }): JournalSession | null {
  const { owner, role, generation } = input;
  if (!owner || (role ?? "traveler") !== "traveler" || viewingAsFamily() || generation !== liveGeneration) return null;
  return { owner: ownerKey(owner), generation, epoch };
}
const live = (s: JournalSession) => s.generation === liveGeneration && s.epoch === epoch;
class Stale extends Error {}
const ensureLive = (s: JournalSession) => {
  if (!live(s)) throw new Stale();
};

// ---------- the waiting list (IndexedDB) ----------
const dbName = () => `${tripSettings().storagePrefix}-journal`;
const POSTS = "posts";
/** Unfinished compositions, one per account. */
const COMPOSITIONS = "compositions";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName(), 2);
    let settled = false;
    // Another tab holds the old version open. Don't wait for it forever; a connection arriving later is closed.
    req.onblocked = () => {
      settled = true;
      reject(new Error("journal-storage-blocked"));
    };
    req.onupgradeneeded = (e) => {
      const db = req.result;
      const posts = db.objectStoreNames.contains(POSTS) ? req.transaction!.objectStore(POSTS) : db.createObjectStore(POSTS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(COMPOSITIONS)) db.createObjectStore(COMPOSITIONS, { keyPath: "owner" });
      if (e.oldVersion >= 2) return;
      // Posts from before accounts were recorded: nobody can prove whose they are, so they are held back, never sent.
      posts.openCursor().onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        if (!cursor.value.owner) cursor.update({ ...cursor.value, quarantined: true });
        cursor.continue();
      };
    };
    req.onsuccess = () => {
      if (settled) req.result.close();
      else resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}
/** `s` is checked after the connection opens, right before the transaction starts, so a clean-up that came first always wins. */
async function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>, s?: JournalSession): Promise<T> {
  const db = await open();
  try {
    if (s) ensureLive(s);
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(store, mode);
      const req = run(t.objectStore(store));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}
/**
 * Photos go into IndexedDB as bytes, not Blobs: WebKit (every iPhone browser) refuses Blobs in some contexts,
 * which would lose a post at the moment it's written. Rows from before this still hold a Blob and read back fine.
 */
type StoredPhoto<P> = Omit<P, "blob"> & { blob?: Blob; bytes?: ArrayBuffer; type?: string };
const toStored = async <P extends { blob: Blob }>({ blob, ...rest }: P): Promise<StoredPhoto<P>> => ({ ...rest, bytes: await blob.arrayBuffer(), type: blob.type }) as unknown as StoredPhoto<P>;
const fromStored = <P extends { blob: Blob }>({ bytes, type, ...rest }: StoredPhoto<P>): P => ({ ...rest, blob: rest.blob ?? new Blob([bytes ?? new ArrayBuffer(0)], { type: type ?? "" }) }) as unknown as P;

const decoded = (p: QueuedPost) => ({ ...p, photos: (p.photos as StoredPhoto<JournalQueuedPhoto>[]).map(fromStored) }) as QueuedPost;
const allPosts = async () => (await tx<QueuedPost[]>(POSTS, "readonly", (store) => store.getAll() as IDBRequest<QueuedPost[]>)).map(decoded);
/** The post as it is now: the only thing a send may act on, since it can be discarded at any moment. */
const currentPost = async (postId: string, s: JournalSession) => {
  const row = await tx<QueuedPost | undefined>(POSTS, "readonly", (store) => store.get(postId) as IDBRequest<QueuedPost | undefined>, s);
  return row && row.owner === s.owner && !row.quarantined ? decoded(row) : null;
};
const queued = async (owner: string) => (await allPosts()).filter((p) => p.owner === owner && !p.quarantined);
/** Change a waiting post that's still there: work in flight can't bring back one that was discarded meanwhile. */
const patch = (postId: string, change: (p: QueuedPost) => QueuedPost, s: JournalSession) =>
  tx(
    POSTS,
    "readwrite",
    (store) => {
      const req = store.get(postId);
      req.onsuccess = () => {
        const row = req.result as QueuedPost | undefined;
        if (row?.owner === s.owner) store.put(change(row));
      };
      return req;
    },
    s,
  );
/** Both stores in one transaction, so a post and its draft can't both exist, or both vanish. */
async function moveBetweenStores(s: JournalSession, run: (posts: IDBObjectStore, compositions: IDBObjectStore) => void) {
  const db = await open();
  try {
    ensureLive(s);
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([POSTS, COMPOSITIONS], "readwrite");
      run(t.objectStore(POSTS), t.objectStore(COMPOSITIONS));
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}
/** Only ever the session's own post. */
const forget = (postId: string, s: JournalSession) =>
  tx(
    POSTS,
    "readwrite",
    (store) => {
      const req = store.get(postId);
      req.onsuccess = () => {
        if ((req.result as QueuedPost | undefined)?.owner === s.owner) store.delete(postId);
      };
      return req;
    },
    s,
  );

/** How many posts this account still has waiting (the sign-out step warns about them). */
export const unsentJournalCount = async (email: string) => {
  const owner = ownerKey(email);
  const [posts, draft] = await Promise.all([queued(owner), tx<JournalComposition | undefined>(COMPOSITIONS, "readonly", (store) => store.get(owner) as IDBRequest<JournalComposition | undefined>)]);
  return posts.length + (draft ? 1 : 0);
};

/**
 * Forget one account's journal on this device: its waiting posts and unfinished composition, plus any
 * quarantined posts. Called on sign-out, when the account is removed, and when it turns out to be a family member.
 * Work already under way can't write afterwards: its session stops being live before the delete starts.
 */
export async function forgetJournal(email?: string): Promise<void> {
  const owner = email ? ownerKey(email) : null;
  invalidate();
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction([POSTS, COMPOSITIONS], "readwrite");
      const posts = t.objectStore(POSTS);
      posts.openCursor().onsuccess = (ev) => {
        const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!cursor) return;
        const post = cursor.value as QueuedPost;
        if (post.quarantined || post.owner === owner) cursor.delete();
        cursor.continue();
      };
      if (owner) t.objectStore(COMPOSITIONS).delete(owner);
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

// ---------- an unfinished composition (F23: the same owner-keyed store) ----------
/** Restored for the same account only. Removed on explicit discard, a successful post, sign-out or account removal. */
export interface JournalComposition {
  owner: string;
  draft: JournalDraft;
  photos: { id: string; blob: Blob; name: string; caption?: string }[];
  saved_at: string;
}
export const loadComposition = async (s: JournalSession): Promise<JournalComposition | null> => {
  const row = await tx<JournalComposition | undefined>(COMPOSITIONS, "readonly", (store) => store.get(s.owner) as IDBRequest<JournalComposition | undefined>, s);
  return row ? { ...row, photos: (row.photos as StoredPhoto<JournalComposition["photos"][number]>[]).map(fromStored) } : null;
};
export const saveComposition = async (s: JournalSession, draft: JournalDraft, photos: JournalComposition["photos"]) => {
  const row = { owner: s.owner, draft, photos: await Promise.all(photos.map(toStored)), saved_at: new Date().toISOString() };
  await tx(COMPOSITIONS, "readwrite", (store) => store.put(row), s);
};
export const discardComposition = async (s: JournalSession) => {
  await tx(COMPOSITIONS, "readwrite", (store) => store.delete(s.owner), s);
};

// ---------- the feed: one shared copy for every screen ----------
const FEED_POLL_MS = 60_000;
interface FeedState {
  posts?: JournalPost[];
  /** This person's "last seen", as the server had it with this feed. */
  seen?: JournalSeen;
  failed: boolean;
}
let feedState: FeedState = { failed: false };
let feedRun = 0;
let feedBusy = false;
const feedListeners = new Set<() => void>();
const emitFeed = () => feedListeners.forEach((l) => l());
function resetFeed() {
  feedRun++;
  feedBusy = false;
  feedState = { failed: false };
  queueMicrotask(() => {
    emitFeed();
    if (feedListeners.size) void refreshFeed(true);
  });
}
/** `force`: something just changed, so a request already on its way may be out of date. */
async function refreshFeed(force = false): Promise<void> {
  if (feedBusy && !force) return;
  const run = ++feedRun;
  feedBusy = true;
  try {
    const { posts, seen } = await api<{ posts: JournalPost[]; seen?: JournalSeen }>("GET", viewingAsFamily() ? "/api/journal?as=family" : "/api/journal");
    if (run !== feedRun) return;
    feedState = { posts, seen, failed: false };
  } catch {
    if (run !== feedRun) return;
    feedState = { ...feedState, failed: true }; // what was already on screen stays
  }
  feedBusy = false;
  emitFeed();
}
/**
 * Change one post in the shared feed copy at once (a reaction or reply before the server answers). A refresh
 * already on its way is superseded, so it can't put back what was there before.
 */
export function updateFeedPost(postId: string, change: (p: JournalPost) => JournalPost) {
  if (!feedState.posts) return;
  feedRun++;
  feedBusy = false;
  feedState = { ...feedState, posts: feedState.posts.map((p) => (p.id === postId ? change(p) : p)) };
  emitFeed();
}
/** The feed as it is now (for an optimistic change to roll back to). */
export const feedPost = (postId: string) => feedState.posts?.find((p) => p.id === postId);
/** Fetch the feed again now, if anything is showing it. */
export const refreshJournalFeed = () => {
  if (feedListeners.size) void refreshFeed(true);
};
/** Subscribe to the shared feed without the rest of useJournal (counts, the activity cue). */
export const useJournalFeed = () => useSyncExternalStore(subscribeFeed, () => feedState);

/** A planning note written as a post becomes a comment on its item (travelers only); the post leaves the journal. */
export async function moveJournalPostToComment(postId: string): Promise<void> {
  await api("POST", `/api/journal/${encodeURIComponent(postId)}/to-comment`);
  await refreshFeed(true);
}

/** After a change: only worth a request if something is showing the feed (subscribing loads it anyway). */
const feedChanged = () => {
  if (feedListeners.size) void refreshFeed(true);
};
let stopFeedWatch: (() => void) | null = null;
function startFeedWatch() {
  const whenVisible = () => {
    if (document.visibilityState === "visible") void refreshFeed();
  };
  const timer = setInterval(whenVisible, FEED_POLL_MS);
  window.addEventListener("focus", whenVisible);
  window.addEventListener("online", whenVisible);
  document.addEventListener("visibilitychange", whenVisible);
  return () => {
    clearInterval(timer);
    window.removeEventListener("focus", whenVisible);
    window.removeEventListener("online", whenVisible);
    document.removeEventListener("visibilitychange", whenVisible);
  };
}
function subscribeFeed(listener: () => void) {
  feedListeners.add(listener);
  stopFeedWatch ??= startFeedWatch();
  void refreshFeed();
  return () => {
    feedListeners.delete(listener);
    if (!feedListeners.size) {
      stopFeedWatch?.();
      stopFeedWatch = null;
    }
  };
}

const noFeed = () => () => {};

// ---------- delivery: what's happening with the waiting posts ----------
export type DeliveryState = "idle" | "sending" | "offline" | "unreachable" | "signin" | "busy" | "server" | "forbidden" | "preview" | "archived" | "storage";
export interface Delivery {
  state: DeliveryState;
  /** When the next automatic try is (epoch ms), if one is planned. */
  retry_at: number | null;
  /** The post on its way right now: it can't be discarded mid-send. */
  sending: string | null;
  version: number;
}
let deliveryState: Delivery = { state: "idle", retry_at: null, sending: null, version: 0 };
const deliveryListeners = new Set<() => void>();
const emitDelivery = () => deliveryListeners.forEach((l) => l());
function setDelivery(change: Partial<Delivery>) {
  deliveryState = { ...deliveryState, ...change, version: deliveryState.version + 1 };
  emitDelivery();
}
const subscribeDelivery = (l: () => void) => {
  deliveryListeners.add(l);
  return () => void deliveryListeners.delete(l);
};

const RETRY_BASE_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
/** Longest a single photo upload may run, however many tries it has had. */
const UPLOAD_MAX_MS = 15 * 60_000;
/** Time for a photo on a slow line: at least 45 seconds, then about 20 KB/s. Doubles with each failed try, or a slow line would restart the same upload forever. */
const uploadTimeout = (bytes: number, attempts: number) => Math.min(UPLOAD_MAX_MS, Math.max(45_000, 20_000 + (bytes / 20_000) * 1000) * 2 ** Math.min(attempts, 4));
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempts = 0;
function stopRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryAttempts = 0;
}
/** Plan the next try. Whatever went wrong, a timed state always has a timer behind it. */
function planRetry(state: DeliveryState, hinted: number | undefined, kick: () => void) {
  // Offline, unreachable and busy are normal on the trip; the rest is worth a line (once per launch, src/lib/log.ts).
  if (state === "server" || state === "storage") clientLog.warn("client.journal_retry", { state });
  const delay = hinted ?? Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempts);
  retryAttempts++;
  setDelivery({ state, sending: null, retry_at: Date.now() + delay });
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // The wait is over, so an early timer tick can't be read as still backing off.
    setDelivery({ retry_at: null });
    kick();
  }, delay);
}
const backingOff = () => deliveryState.state === "busy" && !!deliveryState.retry_at && deliveryState.retry_at > Date.now();

/** Why this send didn't go, as the state people see. */
function issueOf(e: unknown): Exclude<DeliveryState, "idle" | "sending"> {
  if (e instanceof ApiError && e.code === "preview_read_only") return "preview";
  // An archived trip (roadmap U.5c) takes no post, ever: stop, like a preview, instead of retrying.
  if (e instanceof ApiError && e.code === "trip_archived") return "archived";
  if (sessionExpired(e)) return "signin";
  if (notOnTrip(e) || (e instanceof ApiError && e.status === 403 && e.fromWorker)) return "forbidden";
  if (e instanceof ApiError && e.status === 429) return "busy";
  if (e instanceof ApiError && e.status >= 500) return "server";
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "offline";
  return "unreachable";
}

// ---------- sending ----------
class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
/** Another account is signed in now (a different tab, say). Not the post's fault: it waits, and the identity is checked again. */
class OwnerMismatch extends Error {}
/** The common API error, sorted into what the send loop does about it. */
function classify(e: unknown): unknown {
  if (e instanceof ApiError && e.status === 409 && e.code === JOURNAL_OWNER_MISMATCH) return new OwnerMismatch();
  if (e instanceof ApiError && e.fromWorker && e.status >= 400 && e.status < 500 && !retryable(e) && e.status !== 403) return new Refused(e.message, e.status);
  return e;
}

const ownerHeader = (s: JournalSession) => ({ [JOURNAL_OWNER_HEADER]: s.owner });

/** A caption must survive encodeURIComponent: a lone surrogate (a half-deleted emoji) would throw on every retry. */
const wellFormed = (text: string) => text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/**
 * One post and its photos, a step at a time: what got through is remembered. The row is read again before every
 * request, so a discard or "leave out the photos" takes effect at once. A refused photo doesn't stop the rest;
 * anything temporary throws and the send resumes from here next time. False: nothing to do (gone, or refused).
 */
async function send(postId: string, s: JournalSession, signal: AbortSignal): Promise<boolean> {
  const post = await currentPost(postId, s);
  if (!post || post.refused) return false;
  if (!post.published) {
    const { photos: _p, refused: _r, refused_status: _rs, owner: _o, quarantined: _q, published: _pu, sent_photos: _sp, target: _t, target_author: _ta, ...body } = post;
    ensureLive(s);
    try {
      await request("POST", "/api/journal", { json: body, headers: ownerHeader(s), signal });
    } catch (e) {
      const sorted = classify(e);
      if (sorted instanceof Refused) clientLog.warn("client.journal_refused", { status: sorted.status, photo: false }, { err: e, ref: e instanceof ApiError ? e.requestId : undefined });
      throw sorted;
    }
    ensureLive(s);
    await patch(postId, (p) => ({ ...p, published: true }), s);
    retryAttempts = 0;
    feedChanged();
  }
  let refusal: Refused | null = null;
  const tried = new Set<string>();
  for (;;) {
    ensureLive(s);
    const now = await currentPost(postId, s);
    if (!now) return false;
    const photo = now.photos.find((p) => !tried.has(p.id));
    if (!photo) break;
    tried.add(photo.id);
    const caption = photo.caption ? wellFormed(photo.caption) : "";
    try {
      await request("PUT", `/api/journal/${now.target ?? postId}/photos/${photo.id}`, {
        raw: photo.blob,
        headers: { "content-type": photo.blob.type || "image/jpeg", ...ownerHeader(s), ...(caption ? { [JOURNAL_CAPTION_HEADER]: encodeURIComponent(caption) } : {}) },
        timeoutMs: uploadTimeout(photo.blob.size, retryAttempts),
        signal,
      });
    } catch (e) {
      const sorted = classify(e);
      if (!(sorted instanceof Refused)) throw sorted;
      clientLog.warn("client.journal_refused", { status: sorted.status, photo: true }, { err: e, ref: e instanceof ApiError ? e.requestId : undefined });
      ensureLive(s);
      refusal = sorted;
      continue;
    }
    ensureLive(s);
    await patch(postId, (p) => ({ ...p, photos: p.photos.filter((x) => x.id !== photo.id), sent_photos: (p.sent_photos ?? 0) + 1 }), s);
    retryAttempts = 0;
    feedChanged();
  }
  if (refusal) throw refusal;
  ensureLive(s);
  return true;
}

const flushes = new Map<string, Promise<void>>();
/** A post added during a flush asks for another pass rather than waiting for the next reconnect. */
const passAgain = new Set<string>();

/** Sends everything waiting, once. True when it should stop: a problem that would hit every post, or the account changed. */
async function flushPass(s: JournalSession, signal: AbortSignal, onOwnerMismatch: (() => void) | undefined, kick: () => void): Promise<boolean> {
  setDelivery({ state: "sending", retry_at: null });
  for (const post of await queued(s.owner)) {
    if (!live(s)) return true;
    setDelivery({ sending: post.id });
    try {
      if (!(await send(post.id, s, signal))) continue;
      await forget(post.id, s);
      retryAttempts = 0;
    } catch (e) {
      // The account changed or was cleaned up: whatever was answered, nothing is written.
      if (!live(s)) return true;
      if (e instanceof Stale) return true;
      if (e instanceof OwnerMismatch) {
        setDelivery({ state: "idle", sending: null });
        onOwnerMismatch?.();
        return true;
      }
      if (e instanceof Refused) {
        await patch(post.id, (p) => ({ ...p, refused: e.message, refused_status: e.status }), s);
        continue;
      }
      const state = issueOf(e);
      // Sign-in, a refused account and a preview don't clear with time; the rest is retried while the app is open.
      if (state === "signin" || state === "forbidden" || state === "preview" || state === "archived") {
        clientLog.warn("client.journal_retry", { state });
        setDelivery({ state, sending: null, retry_at: null });
      }
      else planRetry(state, e instanceof ApiError ? e.retryAfterMs : undefined, kick);
      return true;
    }
  }
  setDelivery({ state: "idle", sending: null, retry_at: null });
  return false;
}

function flush(s: JournalSession, onOwnerMismatch?: () => void, kick: () => void = () => {}): Promise<void> {
  const key = `${s.owner}|${s.generation}|${s.epoch}`;
  const running = flushes.get(key);
  if (running) {
    passAgain.add(key);
    return running;
  }
  const ac = new AbortController();
  inFlight.add(ac);
  const run = (async () => {
    let stop = false;
    do {
      passAgain.delete(key);
      stop = await flushPass(s, ac.signal, onOwnerMismatch, kick);
    } while (!stop && passAgain.has(key) && live(s));
  })()
    .catch((e) => {
      // This phone's storage failed (reading the list, recording a refusal): never stop silently.
      if (!(e instanceof Stale) && live(s)) planRetry("storage", undefined, kick);
    })
    .finally(() => {
      inFlight.delete(ac);
      flushes.delete(key);
      passAgain.delete(key);
      if (live(s) && deliveryState.state === "sending") setDelivery({ state: "idle", sending: null });
    });
  flushes.set(key, run);
  return run;
}

export interface ComposedPhoto {
  id: string;
  blob: Blob;
  name: string;
  caption?: string;
}

export interface JournalAccount {
  owner?: string | null;
  role?: string | null;
  generation?: number;
  canPost?: boolean;
  confirmed?: boolean;
  onOwnerMismatch?: () => void;
  /** false: don't load or poll the feed (the composer in the shell needs none of it). */
  feed?: boolean;
}

/** Sends this account's waiting posts, now and whenever the app comes back. Needs no screen: the shell mounts it too, so reopening on Home still delivers. */
export function useJournalSender({ owner, role, generation, canPost = false, confirmed = false, onOwnerMismatch }: JournalAccount) {
  const session = useCallback(() => (canPost ? journalSession({ owner, role, generation }) : null), [canPost, owner, role, generation]);
  const kick = useCallback(() => {
    const s = session();
    if (s && confirmed && !backingOff()) void flush(s, onOwnerMismatch, kick).catch(() => {});
  }, [session, confirmed, onOwnerMismatch]);
  useEffect(() => {
    kick();
    const again = () => {
      if (document.visibilityState === "visible") kick();
    };
    const online = () => {
      retryAttempts = 0;
      kick();
    };
    window.addEventListener("online", online);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [kick]);
  return kick;
}

/**
 * `owner`, `role` and `generation` say who this is (they must all be current for anything to be saved or sent).
 * `canPost`: this screen writes. `confirmed`: /api/me has answered for this account in this session, so sends may start.
 * Without it (offline, a remembered identity) a traveler can still write: posts wait until the account is confirmed.
 * `onOwnerMismatch`: the server says someone else is signed in now; ask who (the post stays, unsent).
 */
export function useJournal(opts: JournalAccount = {}) {
  const { owner, role, generation, canPost = false, confirmed = false, onOwnerMismatch } = opts;
  const feed = useSyncExternalStore(opts.feed === false ? noFeed : subscribeFeed, () => feedState);
  const delivery = useSyncExternalStore(subscribeDelivery, () => deliveryState);
  const [waiting, setWaiting] = useState<QueuedPost[]>([]);
  const kick = useJournalSender(opts);
  const session = useCallback(() => (canPost ? journalSession({ owner, role, generation }) : null), [canPost, owner, role, generation]);

  const readWaiting = useCallback(async () => {
    const s = session();
    if (!s) {
      setWaiting([]);
      return;
    }
    const rows = await queued(s.owner).catch(() => []);
    if (live(s)) setWaiting(rows);
  }, [session]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: every change in delivery may have changed the list
  useEffect(() => {
    void readWaiting();
  }, [readWaiting, delivery.version]);

  const add = useCallback(
    /** `keepDraft`: a saved draft couldn't be read, so this post isn't that draft and mustn't erase it. */
    async (draft: JournalDraft, files: (File | ComposedPhoto)[], options: { keepDraft?: boolean } = {}) => {
      track("journal.post");
      const s = session();
      if (!s) throw new Error("journal-unavailable");
      const photos = await Promise.all(files.map(async (f) => (f instanceof Blob ? { id: id("photo"), blob: await shrinkPhoto(f as File), name: (f as File).name } : { ...f, id: id("photo") })));
      const post = { ...draft, id: id("post"), owner: s.owner, photos: await Promise.all(photos.map(toStored)) };
      await moveBetweenStores(s, (posts, compositions) => {
        posts.put(post);
        if (!options.keepDraft) compositions.delete(s.owner);
      });
      await readWaiting();
      // Not awaited: a slow send must not hold the composer. The waiting list shows how it goes.
      kick();
    },
    [session, readWaiting, kick],
  );

  /** Add photos to someone else's post (a shared entry): they wait and send like a post's own photos. */
  const addPhotosTo = useCallback(
    async (target: Pick<JournalPost, "id" | "author" | "trip_date" | "travelers_only">, files: (File | ComposedPhoto)[]) => {
      track("journal.add_photos");
      const s = session();
      if (!s) throw new Error("journal-unavailable");
      const photos = await Promise.all(files.map(async (f) => (f instanceof Blob ? { id: id("photo"), blob: await shrinkPhoto(f as File), name: (f as File).name } : { ...f, id: id("photo") })));
      const entry: QueuedPost = { id: id("add"), target: target.id, target_author: target.author, published: true, owner: s.owner, trip_date: target.trip_date, kind: null, items: [], body: "", travelers_only: target.travelers_only, photos };
      const stored = { ...entry, photos: await Promise.all(photos.map(toStored)) };
      await tx(POSTS, "readwrite", (store) => store.put(stored), s);
      await readWaiting();
      kick();
    },
    [session, readWaiting, kick],
  );

  /** Remove one photo from a post: one this person added, or any on their own post. */
  const removePhoto = useCallback(async (postId: string, photoId: string) => {
    await api("DELETE", `/api/journal/${encodeURIComponent(postId)}/photos/${encodeURIComponent(photoId)}`);
    await refreshFeed(true);
  }, []);

  const remove = useCallback(async (postId: string) => {
    await api("DELETE", `/api/journal/${postId}`);
    await refreshFeed(true);
  }, []);

  /** Stop tracking this entry. A published one stays online; only its unsent photos are dropped. */
  const discard = useCallback(
    async (postId: string) => {
      const s = session();
      if (!s) return;
      await forget(postId, s);
      setWaiting(await queued(s.owner));
    },
    [session],
  );

  /** Try a refused entry again as it stands (a refusal may no longer apply). */
  const retry = useCallback(
    async (postId: string) => {
      const s = session();
      if (!s) return;
      await patch(postId, ({ refused: _r, refused_status: _s, ...p }) => p, s);
      await readWaiting();
      retryAttempts = 0;
      stopRetry();
      if (confirmed) void flush(s, onOwnerMismatch, kick).catch(() => {});
    },
    [session, confirmed, onOwnerMismatch, kick, readWaiting],
  );

  /** Try everything now rather than at the next timed attempt. */
  const retryNow = useCallback(() => {
    retryAttempts = 0;
    stopRetry();
    setDelivery({ retry_at: null });
    kick();
  }, [kick]);

  /**
   * Take a refused post that never reached the server back into the composer. False when there's nothing to take
   * back: it's gone, or its text is already online.
   */
  const editRefused = useCallback(
    async (postId: string) => {
      const s = session();
      if (!s) return false;
      const post = (await queued(s.owner)).find((p) => p.id === postId);
      if (!post || post.published) return false;
      const composition = {
        owner: s.owner,
        draft: { trip_date: post.trip_date, kind: post.kind, items: journalItemsOf(post), body: post.body, travelers_only: post.travelers_only },
        photos: await Promise.all(post.photos.map((p) => toStored({ id: p.id, blob: p.blob, name: p.name ?? "photo", ...(p.caption ? { caption: p.caption } : {}) }))),
        saved_at: new Date().toISOString(),
      };
      await moveBetweenStores(s, (posts, compositions) => {
        compositions.put(composition);
        posts.delete(postId);
      });
      setWaiting(await queued(s.owner));
      return true;
    },
    [session],
  );

  const loadDraft = useCallback(async () => {
    const s = session();
    return s ? loadComposition(s) : null;
  }, [session]);
  const saveDraft = useCallback(
    async (draft: JournalDraft, photos: JournalComposition["photos"]) => {
      const s = session();
      if (s) await saveComposition(s, draft, photos);
    },
    [session],
  );
  const dropDraft = useCallback(async () => {
    const s = session();
    if (s) await discardComposition(s);
  }, [session]);

  return {
    posts: feed.posts,
    seen: feed.seen,
    failed: feed.failed,
    waiting,
    delivery,
    add,
    addPhotosTo,
    removePhoto,
    remove,
    discard,
    retry,
    retryNow,
    editRefused,
    loadDraft,
    saveDraft,
    dropDraft,
    reload: refreshFeed,
    canCompose: canPost && !!journalSession({ owner, role, generation }) && delivery.state !== "preview" && delivery.state !== "archived",
  };
}
