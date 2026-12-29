/**
 * What is new in Explore for me (decided 2026-12-10): the options planning help found on the trip's own sites to search that I have not
 * seen yet. The Worker says what was found and which of them I have seen (GET /api/trip/explore/new); the rule is
 * src/shared/explore-new.ts; this file loads the answer for the account and keeps it in step with what I do.
 *
 *   const mine = useNewInExplore()                 // { restaurant: [{ id, name, at }], experience: [...], shop: [...], hotel: [...] }, newest first
 *   const fresh = useExploreVisit("restaurant")    // an Explore list: the ids that were new at any moment of this visit
 *   markExploreSeen([id])                          // this option's "New" mark was on my screen (components/explore/NewMark.tsx)
 *
 * An option is seen one at a time, when its card was on screen: opening a list does not clear what a filter, a closed group or the
 * map kept out of sight. The marks are mine, not this device's (as a document's are): the Worker keeps them. A mark shows here at
 * once and is sent without the write queue. One that could not be sent is taken back, so the option is new again and its row on Home
 * returns, and it is sent again when there is signal, when the app comes back to the front, or when the option is seen again.
 * The answer is asked for again on entering Home or a list, so a run's finds appear, and old ones go, without a reload.
 * Travelers only: for a follower, a traveler previewing the family view, or nobody signed in, nothing is asked and nothing is new.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useContent } from "@/lib/content";
import { useOptionalPeople } from "@/lib/people";
import { request } from "@/lib/people-api";
import { EXPLORE_SEEN_MAX, NO_EXPLORE_NEWS, newForMe, type ExploreNew } from "@/shared/explore-new";
import { DISCOVER_ITEM_KINDS, type DiscoverItemKind } from "@/shared/trip-sources";

const BASE = "/api/trip/explore";
/** Asked again when the app comes back to the front after this long. */
export const EXPLORE_NEW_STALE_MS = 5 * 60_000;
/** Asked again on entering Home or an Explore list, unless it was asked this recently (two parts of one page ask once). */
export const EXPLORE_NEW_ENTRY_MS = 15_000;
/** Options seen within this long go to the Worker together: a screenful of cards is one request. */
export const EXPLORE_SEEN_SEND_MS = 400;

/** The Worker's answer, and what I have done since: what it holds, what is on its way, and what could not be sent. */
let found: ExploreNew["found"] = [];
let confirmed = new Set<string>();
let sending = new Set<string>();
let unsent = new Set<string>();
/** Marked and not sent yet (part of `sending`). */
let queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
/** What the hooks read: seen is what the Worker holds and what is on its way. */
let news: ExploreNew = NO_EXPLORE_NEWS;
/** Whose answer `news` is (an account id): another account's is never shown. */
let owner: string | null = null;
let inFlight: Promise<void> | null = null;
let generation = 0;
let loadedAt = 0;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
function emit() {
  news = { found, seen: [...new Set([...confirmed, ...sending])] };
  for (const l of listeners) l();
}

/** Load the answer for this account (once; `force` asks again). A failure leaves what is on screen: nothing new is not an error. */
export function loadExploreNew(account: string | null, opts: { force?: boolean } = {}): Promise<void> {
  if (account !== owner) {
    owner = account;
    generation++;
    inFlight = null;
    loadedAt = 0;
    found = [];
    confirmed = new Set();
    sending = new Set();
    unsent = new Set();
    queued = new Set();
    if (timer) clearTimeout(timer);
    timer = null;
    emit();
  }
  if (!account) return Promise.resolve();
  if (inFlight) return inFlight;
  if (loadedAt && !opts.force) return Promise.resolve();
  const mine = generation;
  const run = request<ExploreNew>("GET", `${BASE}/new`)
    .then((r) => {
      if (mine !== generation) return;
      loadedAt = Date.now();
      found = r.found ?? [];
      // What I marked on this device while the answer was on its way is not undone by it.
      confirmed = new Set([...confirmed, ...(r.seen ?? [])]);
      emit();
      // The Worker answered: what could not be sent before can be now.
      retryExploreSeen();
    })
    .catch(() => {})
    .finally(() => {
      if (inFlight === run) inFlight = null;
    });
  inFlight = run;
  return run;
}

async function send(): Promise<void> {
  timer = null;
  const ids = [...queued];
  queued = new Set();
  if (!ids.length || !owner) return;
  const mine = generation;
  let ok = true;
  try {
    for (let i = 0; i < ids.length; i += EXPLORE_SEEN_MAX) await request("PUT", `${BASE}/seen`, { json: { ids: ids.slice(i, i + EXPLORE_SEEN_MAX) } });
  } catch {
    ok = false;
  }
  if (mine !== generation) return;
  // Sent: the Worker holds them. Not sent: they are taken back, so they are new again here, and kept to send again.
  for (const id of ids) {
    sending.delete(id);
    (ok ? confirmed : unsent).add(id);
  }
  emit();
}

/** These options' "New" marks were on my screen: seen at once here, and told to the Worker (never waited for). */
export function markExploreSeen(ids: readonly string[]): void {
  if (!owner) return;
  const fresh = ids.filter((id) => !confirmed.has(id) && !sending.has(id));
  if (!fresh.length) return;
  for (const id of fresh) {
    sending.add(id);
    queued.add(id);
    unsent.delete(id);
  }
  emit();
  timer ??= setTimeout(() => void send(), EXPLORE_SEEN_SEND_MS);
}

/** Send again what could not be sent (there is signal again, or the app is back at the front). */
export function retryExploreSeen(): void {
  if (unsent.size) markExploreSeen([...unsent]);
}

/** The Worker's answer for the signed-in traveler: asked on entering a page that shows it, and again when the app comes back to the front. */
function useExploreNews(): ExploreNew {
  const people = useOptionalPeople();
  const account = people?.isTraveler ? (people.myId ?? null) : null;
  const current = useSyncExternalStore(subscribe, () => news);
  useEffect(() => {
    // Entering Home or a list: what a run found since, and what is no longer new, without a reload.
    void loadExploreNew(account, { force: Date.now() - loadedAt >= EXPLORE_NEW_ENTRY_MS });
  }, [account]);
  useEffect(() => {
    if (!account) return;
    const again = () => {
      if (document.visibilityState !== "visible" || owner !== account) return;
      if (Date.now() - loadedAt >= EXPLORE_NEW_STALE_MS) void loadExploreNew(account, { force: true });
      else retryExploreSeen();
    };
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [account]);
  return account && owner === account ? current : NO_EXPLORE_NEWS;
}

export interface NewOption {
  id: string;
  name: string;
  /** When it was found. */
  at: string;
}
export type NewInExplore = Record<DiscoverItemKind, NewOption[]>;

const ROWS: Record<DiscoverItemKind, "restaurants" | "experiences" | "shopping" | "hotels"> = { restaurant: "restaurants", experience: "experiences", shop: "shopping", hotel: "hotels" };

/** The found options that are new for me, by list, newest first, each with its name from the plan. Empty for anyone but a traveler. */
export function useNewInExplore(): NewInExplore {
  const answer = useExploreNews();
  const { data } = useContent();
  const people = useOptionalPeople();
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const k of DISCOVER_ITEM_KINDS) for (const r of (data?.[ROWS[k]] ?? []) as { id: string; status: string; name_en: string }[]) if (r.status !== "rejected") names.set(r.id, r.name_en);
    const mine = newForMe(answer, { inPlan: (id) => names.has(id), reacted: (id) => (people?.myVote(id) ?? 0) !== 0 }, Date.now());
    return Object.fromEntries(DISCOVER_ITEM_KINDS.map((k) => [k, mine[k].map((f) => ({ ...f, name: names.get(f.id) ?? "" }))])) as NewInExplore;
  }, [answer, data, people]);
}

/**
 * An Explore list of one kind: the ids that were new for me at any moment of this visit, so a "New" mark stays for the visit after
 * its option was seen. Opening the list records nothing: each mark says when it was on screen (`markExploreSeen`).
 */
export function useExploreVisit(kind: DiscoverItemKind | null): ReadonlySet<string> {
  const mine = useNewInExplore();
  const shown = useRef(new Set<string>());
  // What was new at any moment of this visit stays marked: an option found while the list is open is marked too.
  for (const f of kind ? mine[kind] : []) shown.current.add(f.id);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the set is added to during render; its size says when it changed
  return useMemo(() => new Set(shown.current), [shown.current.size]);
}
