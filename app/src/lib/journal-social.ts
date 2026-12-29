/**
 * The journal as a conversation (post-trip B4, F1, F3, F4): reactions, replies, the reader's language and what's new.
 *
 *   await toggleReaction(post, "heart", viewer.name)       // applies at once, rolled back if the server says no
 *   await sendReply(post, "¡Qué bonito!", viewer.name)      // true once it's saved
 *   const { total } = useJournalActivity()                 // unseen posts / reactions / replies, for a cue
 *   markJournalSeen(email, { feed: newestPostAt })          // the server's marker, with this phone's as a fallback
 *
 * Reactions and replies are the first things family members write. They don't go through the travelers' write
 * queue (it is built on the travelers' shared state); each is a direct call with an idempotency key, shown at once
 * and rolled back with a message if it fails. Offline, they fail fast and say so.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { t } from "@/i18n";
import { tripToday } from "@/shared/deadline";
import { detectLang } from "@/shared/detect-lang";
import type { JournalActivity, JournalPost, JournalReactionKey, JournalReply, JournalSeen, Lang } from "@/shared/api";
import { feedPost, journalGeneration, refreshJournalFeed, updateFeedPost } from "./journal";
import { api } from "./people-api";
import { toast } from "./toast";
import { track } from "./track";
import { newWriteId, writeHeaders } from "./write-queue";
import { tripSettings } from "@/shared/trip-settings";

const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private mode or storage refused: the server's copy is the one that counts.
    }
  },
};

// ---------- the reader's language (F3) ----------
const originalKey = () => `${tripSettings().storagePrefix}.journal.original`;
const originalListeners = new Set<() => void>();
let showOriginal = store.get(originalKey()) === "1";
/** "See original" is remembered for every post, on this device, until switched back. */
export function useShowOriginal(): [boolean, (on: boolean) => void] {
  const value = useSyncExternalStore(
    (l) => {
      originalListeners.add(l);
      return () => void originalListeners.delete(l);
    },
    () => showOriginal,
  );
  const set = useCallback((on: boolean) => {
    showOriginal = on;
    store.set(originalKey(), on ? "1" : "0");
    track("journal.original", { detail: on ? "on" : "off" });
    originalListeners.forEach((l) => l());
  }, []);
  return [value, set];
}

/**
 * What a reader sees of some words: the translation into their language when there is one (and they haven't asked
 * for the original), else the words as written. `translated` is false when nothing was swapped.
 */
export function readerText(original: string, written: Lang | null | undefined, translations: Partial<Record<Lang, string | undefined>> | undefined, reader: Lang, wantOriginal: boolean) {
  const from = written ?? detectLang(original);
  const other = translations?.[reader];
  // Already in the reader's language, nothing translated, or a "translation" that changed nothing.
  const available = !!other && from !== reader && other.trim() !== original.trim();
  return { text: available && !wantOriginal ? other! : original, translated: available && !wantOriginal, available, from };
}

// ---------- reactions and replies (F1) ----------
const enc = encodeURIComponent;

/** Tap a reaction: on if it was off, off if it was on. */
export async function toggleReaction(post: JournalPost, key: JournalReactionKey, me: string): Promise<void> {
  const before = feedPost(post.id)?.reactions ?? post.reactions ?? [];
  const on = !before.find((r) => r.key === key)?.mine;
  const next = (list: JournalPost["reactions"] = []) => {
    const has = list.find((r) => r.key === key);
    if (on) return has ? list.map((r) => (r.key === key ? { ...r, mine: true, by: [...r.by, me] } : r)) : [...list, { key, by: [me], mine: true }];
    return list.flatMap((r) => (r.key !== key ? [r] : r.by.length <= 1 ? [] : [{ ...r, mine: false, by: removeOnce(r.by, me) }]));
  };
  updateFeedPost(post.id, (p) => ({ ...p, reactions: next(p.reactions) }));
  try {
    await api(on ? "PUT" : "DELETE", `/api/journal/${enc(post.id)}/reactions/${key}`, undefined, writeHeaders(newWriteId()));
    track("journal.react", { detail: key });
  } catch {
    updateFeedPost(post.id, (p) => ({ ...p, reactions: before }));
    toast.error(t.journal.reactFailed);
  }
}
const removeOnce = (names: string[], name: string) => {
  const i = names.lastIndexOf(name);
  return i < 0 ? names : [...names.slice(0, i), ...names.slice(i + 1)];
};

const replyId = () => `reply-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** Post a short reply. Shown at once; false (and taken back off the post) if it couldn't be saved. */
export async function sendReply(post: JournalPost, body: string, me: string, opts: { lang: Lang; family: boolean }): Promise<boolean> {
  const draft: JournalReply = { id: replyId(), author: me, family: opts.family, body: body.trim(), lang: opts.lang, created_at: new Date().toISOString(), mine: true, removable: true };
  updateFeedPost(post.id, (p) => ({ ...p, replies: [...(p.replies ?? []), draft] }));
  try {
    const saved = await api<JournalReply>("POST", `/api/journal/${enc(post.id)}/replies`, { id: draft.id, body: draft.body, lang: opts.lang }, writeHeaders(newWriteId()));
    updateFeedPost(post.id, (p) => ({ ...p, replies: (p.replies ?? []).map((r) => (r.id === draft.id ? { ...saved, mine: true } : r)) }));
    track("journal.reply");
    // The translation arrives with the next read of the feed.
    setTimeout(refreshJournalFeed, 8_000);
    return true;
  } catch {
    updateFeedPost(post.id, (p) => ({ ...p, replies: (p.replies ?? []).filter((r) => r.id !== draft.id) }));
    toast.error(t.journal.replyFailed);
    return false;
  }
}

export async function deleteReply(post: JournalPost, reply: JournalReply): Promise<void> {
  const before = feedPost(post.id)?.replies ?? post.replies ?? [];
  updateFeedPost(post.id, (p) => ({ ...p, replies: (p.replies ?? []).filter((r) => r.id !== reply.id) }));
  try {
    await api("DELETE", `/api/journal/${enc(post.id)}/replies/${enc(reply.id)}`, undefined, writeHeaders(newWriteId()));
  } catch {
    updateFeedPost(post.id, (p) => ({ ...p, replies: before }));
    toast.error(t.journal.replyDeleteFailed);
  }
}

// ---------- last seen and what's new (F4) ----------
const seenKey = (email: string) => `${tripSettings().storagePrefix}.journal.seen.${email.trim().toLowerCase()}`;
const later = (a: string | null | undefined, b: string | null | undefined) => (!a ? (b ?? null) : !b ? a : a > b ? a : b);

/** This person's marker: the server's, or this phone's if it's later (an update that hasn't reached the server). */
export function lastSeen(email: string | undefined | null, server: JournalSeen | undefined): JournalSeen {
  let local: Partial<JournalSeen> = {};
  if (email)
    try {
      local = JSON.parse(store.get(seenKey(email)) ?? "{}") as Partial<JournalSeen>;
    } catch {
      local = {};
    }
  return { feed: later(server?.feed, local.feed), activity: later(server?.activity, local.activity) };
}

const activityListeners = new Set<() => void>();
/** Move the marker forward: on this phone at once, and on the server for the person's other devices. */
export async function markJournalSeen(email: string | undefined | null, seen: Partial<JournalSeen>): Promise<void> {
  if (!email || (!seen.feed && !seen.activity)) return;
  const merged = lastSeen(email, { feed: seen.feed ?? null, activity: seen.activity ?? null });
  store.set(seenKey(email), JSON.stringify(merged));
  try {
    await api("PUT", "/api/journal/seen", { ...(seen.feed ? { feed: seen.feed } : {}), ...(seen.activity ? { activity: seen.activity } : {}) });
  } catch {
    // This phone remembers; the next visit sends it again.
  }
  activityListeners.forEach((l) => l());
}

/** The newest post, and the newest reaction or reply by someone else, in a feed. */
export function newestIn(posts: JournalPost[] | undefined, me?: string | null) {
  let feed: string | null = null;
  let activity: string | null = null;
  for (const p of posts ?? []) {
    feed = later(feed, p.created_at);
    for (const r of p.replies ?? []) if (!r.mine) activity = later(activity, r.created_at);
  }
  // Reactions carry no time in the feed: a visit counts as having seen them all, so now is the marker.
  if (posts?.some((p) => p.reactions?.some((r) => r.by.some((n) => n !== me)))) activity = later(activity, new Date().toISOString());
  return { feed, activity };
}

export interface JournalActivityCounts {
  newPosts: number;
  reactions: number;
  replies: number;
  /** All of the above. */
  total: number;
}
const ACTIVITY_POLL_MS = 5 * 60_000;
const NONE: JournalActivityCounts = { newPosts: 0, reactions: 0, replies: 0, total: 0 };

// One shared resource for the whole page: every consumer (Home, the tab badge) reads the same counts. One request
// at a time is in flight and shared; one interval and one focus listener run while at least one consumer is
// mounted; a response that belongs to an older request, or to an account that has since changed, is dropped.
let activityCounts: JournalActivityCounts = NONE;
let activityInflight: Promise<void> | null = null;
let activityRequest = 0;
let activityConsumers = 0;
let activityTimer: ReturnType<typeof setInterval> | undefined;
const activitySubs = new Set<() => void>();
const setActivity = (next: JournalActivityCounts) => {
  activityCounts = next;
  activitySubs.forEach((f) => f());
};

/** `force`: ask again even when a request is already running (the journal was just marked seen), making that one stale. */
function loadActivity(force = false): Promise<void> {
  if (activityInflight && !force) return activityInflight;
  if (!force && typeof document !== "undefined" && document.visibilityState === "hidden") return Promise.resolve();
  const request = ++activityRequest;
  const generation = journalGeneration();
  const run = api<JournalActivity>("GET", "/api/journal/activity").then(
    (a) => {
      if (request !== activityRequest || generation !== journalGeneration()) return;
      setActivity({ newPosts: a.new_posts, reactions: a.reactions, replies: a.replies, total: a.new_posts + a.reactions + a.replies });
    },
    () => {
      // Keep what's showing; the cue is only a hint.
    },
  );
  activityInflight = run;
  void run.then(() => {
    if (activityInflight === run) activityInflight = null;
  });
  return run;
}
const refreshActivity = () => void loadActivity(true);
const onFocus = () => void loadActivity();

/** The account changed or was forgotten: drop the counts and let any request still running go unheard. */
export function resetJournalActivity() {
  activityRequest++;
  activityInflight = null;
  setActivity(NONE);
  if (activityConsumers) void loadActivity();
}

function subscribeActivity(f: () => void) {
  activitySubs.add(f);
  return () => void activitySubs.delete(f);
}

function joinActivity() {
  if (activityConsumers++ === 0) {
    activityTimer = setInterval(() => void loadActivity(), ACTIVITY_POLL_MS);
    activityListeners.add(refreshActivity);
    window.addEventListener("focus", onFocus);
  }
  void loadActivity();
  return () => {
    if (--activityConsumers === 0) {
      clearInterval(activityTimer);
      activityListeners.delete(refreshActivity);
      window.removeEventListener("focus", onFocus);
    }
  };
}

/**
 * What's new in the journal for whoever is signed in, since they last opened it: posts by others, and reactions and
 * replies by others. For a quiet cue on the Journal tab or Home ("3 new"). Refreshes on focus, every few minutes,
 * and as soon as the journal is marked seen. `enabled: false` (signed out, a preview) does nothing.
 */
export function useJournalActivity({ enabled = true }: { enabled?: boolean } = {}): JournalActivityCounts {
  const counts = useSyncExternalStore(subscribeActivity, () => activityCounts);
  useEffect(() => (enabled ? joinActivity() : undefined), [enabled]);
  return enabled ? counts : NONE;
}

// ---------- feed order (F4) ----------
export type JournalOrder = "latest" | "by-day";
const orderKey = () => `${tripSettings().storagePrefix}.journal.order`;
/** Latest (newest added first) or By day; remembered on this device. Family start on Latest. */
export function useJournalOrder(isFamily: boolean): [JournalOrder, (o: JournalOrder) => void] {
  const [order, setOrder] = useState<JournalOrder>(() => {
    const saved = store.get(orderKey());
    return saved === "latest" || saved === "by-day" ? saved : isFamily ? "latest" : "by-day";
  });
  const set = useCallback((o: JournalOrder) => {
    setOrder(o);
    store.set(orderKey(), o);
  }, []);
  return [order, set];
}

/** The trip date a moment falls on. */
export const tripDateOf = (iso: string) => tripToday(Date.parse(iso));
/** Whole days between the day a post is about and the day it was posted (trip dates); 0 when the same day or earlier. */
export function postedLater(post: Pick<JournalPost, "trip_date" | "created_at">): number {
  const days = Math.round((Date.parse(tripDateOf(post.created_at)) - Date.parse(post.trip_date)) / 86_400_000);
  return days > 0 ? days : 0;
}

/** Posts and photos filed under each trip day (for "3 posts · 12 photos" on day lists). */
export function countsByDay(posts: JournalPost[] | undefined): Map<string, { posts: number; photos: number }> {
  const out = new Map<string, { posts: number; photos: number }>();
  for (const p of posts ?? []) {
    const c = out.get(p.trip_date) ?? { posts: 0, photos: 0 };
    out.set(p.trip_date, { posts: c.posts + 1, photos: c.photos + p.photos.length });
  }
  return out;
}
