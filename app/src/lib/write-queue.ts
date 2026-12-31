/**
 * The write queue (E1): every in-trip change a traveler makes is shown on the phone at once, kept on the phone
 * (IndexedDB, per account), and sent in order whenever the server can be reached. Weak signal or no signal never
 * hides or disables a control. Spends keep their own outbox (people-sync.ts, with conflict handling) and journal
 * posts theirs (journal.ts); everything else goes through here.
 *
 * ---- Adding a queued write (the one way to do it) ----------------------------------------------------------
 *
 * 1. Define it once, at module level (lib/people-writes.ts holds the people layer's), so a write still waiting
 *    after a reload can be shown again before it is sent:
 *
 *      export const setFoo = defineWrite<{ id: string; on: boolean }, Foo>("foo.set", {
 *        apply: (s, a, ctx) => ({ ...s, foos: ... }),             // the optimistic change: pure, re-run after reload
 *        send: (a, key) => api("PUT", `/api/foo/${a.id}`, { on: a.on }, writeHeaders(key)),
 *        settle: (s, a, r) => ({ ...s, foos: ... }),             // optional: fold in the server's answer (default: apply)
 *        inverse: (a, before) => undoWith(setFoo, { id: a.id, on: !a.on }), // optional: what Undo sends (null: none)
 *        goneIsDone: true,                                        // optional: a 404 means it's already done (deletes)
 *      });
 *
 * 2. Send it from a component (or a PeopleApi method):
 *
 *      const { queued, result, undo } = await people.write(setFoo, { id, on: true }, { toast: t.foo.saved });
 *
 *    `toast` shows a success toast with Undo (when there's an inverse, or while it's still waiting on the phone).
 *    The promise resolves once the server took it, or as soon as it's waiting on the phone (`queued: true`); it
 *    rejects only when the server refused it for good (4xx), after the change was rolled back with an error toast.
 *
 * Rules: `send` must be safe to repeat. A plain set-to-value PUT is; a POST or DELETE passes `writeHeaders(key)`, and
 * the worker (worker/idempotency.ts) answers a repeated key with the first answer. So does a conditional PUT (one with a
 * `base`, which a retry after a lost answer would find already moved): it goes to a route registered as an operation. `key` is the entry's own id,
 * the same on every retry. `send` must call `api` before its first await: the request then carries the time the
 * person made the change (`x-action-at`, the entry's `at`), so a change made in time but sent late still counts.
 * Writes are never sent from a preview, by family members, or for an account other than the one that made them.
 *
 * ---- Order, failures and the "couldn't be sent" list (R4, R5) -------------------------------------------------
 *
 * Writes go one at a time, oldest first. Offline or an expired sign-in stops the queue until the next chance and
 * counts for nothing (that's normal on the trip). Any other failure (429, 5xx, a WAF page) counts against the
 * entry: it is tried again after a growing wait (30 s, 1, 2, 4 min), and after MAX_TRIES failures in a row it is
 * PARKED. An error thrown by the app itself while sending (say a stored write an updated app no longer
 * understands) parks it at once. A refusal (4xx) rolls it back with an error toast, except a time-bound refusal
 * of a change made offline (`proposal_closed`, `not_today_or_tomorrow`, arriving more than a minute after it was
 * made): that one is parked as "arrived too late", not rolled back silently.
 *
 * A write waiting out a back-off (a 429's Retry-After, or the growing wait after a failure) carries its next-eligible
 * time with it (`notBefore`, stored). Every start of a flush reads it: a new write, a refresh, a flush that asked again
 * while one was running, a timer, another tab. Nothing is sent before it, and the writes behind wait too (they go in order).
 *
 * ---- Versions and writes this code does not know (A14) ------------------------------------------------------------
 *
 * Every stored write carries `v` (QUEUE_VERSION; missing means 1, the shape before versions). A write of a kind this code
 * has not defined, or with a `v` newer than this code reads, is NEVER dropped: an older and a newer copy of the app can
 * share one phone's queue. It stays stored and shown as "needs an update" (`needsUpdate`), the known writes behind it
 * go on, except one about the same thing (same `entity` as worked out from its args, or naming its temp id), which waits
 * behind it unsent, so the server never sees the two out of order. Nothing is parked or rewritten for this: once the app
 * is updated the write is simply sent. The format version is read before anything else looks at the payload (Q.11): such a
 * write is not renamed when an add it names is delivered (temp ids, below), not shown on screen (no `apply`), not reported to
 * its owner (`onEvent`), not retried or discarded as a parked write, and its `entity` is worked out defensively. Only the
 * person's Discard removes it. (So a newer-format write naming a temp id keeps the temp id; see docs/evidence/Q.11.) Until then the person may discard them (the "needs an update" line's Discard): they leave
 * the phone unsent, and the writes they held go on.
 *
 * ---- What a write's owner hears (A13) -----------------------------------------------------------------------------
 *
 * A def may take `onEvent`: the queue reports each write's own outcome (added, delivered with the server's answer,
 * parked, unparked, refused, removed), also for writes found in storage after a reload, whether or not any screen
 * that made them is mounted (the plan draft, lib/plan-draft.ts, settles itself this way).
 *
 * A parked write stays on the phone and stays shown; the status line says "1 change couldn't be sent" with Retry
 * (send them again, in order) and Discard (roll them back). Parked writes survive a reload. Everything after a
 * parked write goes on, EXCEPT a write about the same thing (same `entity`, or one that names the parked write's
 * temp id): it is parked with it, "behind" it, so the server never sees them out of order. Retry and Discard act
 * on the whole list, oldest first.
 *
 * ---- Temp ids (R8) ---------------------------------------------------------------------------------------------
 *
 * An add that shows a temp row (`tmp-…`) declares `creates`. When it settles, every later queued write that names
 * the temp id is rewritten with the real id (`result.id`) before it is sent, so ticking or removing a task added
 * offline reaches the right row.
 *
 * ---- Chained writes (H.9) ---------------------------------------------------------------------------------------
 *
 * A def may take `rebase`: when it is delivered, every later queued write is offered to it, and may come back with args
 * that follow from its answer (two edits of one plan row made offline: the second's base becomes the stamp the first
 * one made). It is stored in the same step that takes the delivered write off the queue. Writes go in order, so the
 * ones rewritten have not been sent yet, and none is ever changed under a key the server has seen.
 *
 * ---- Usage events (R9) -----------------------------------------------------------------------------------------
 *
 * Each write records one usage event when it is made: `usage(args)` names it (default: the kind) and
 * `usageNames` lists every name it can give (docs/development/write-usage-events.md lists them all; a test keeps the two
 * equal). An Undo records the original's name with detail `undo`, never a second positive action.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Me, PeopleState } from "@/shared/api";
import { t } from "@/i18n";
import { loadOutboxState, updateOutbox } from "./outbox-store";
import { ApiError, friendlyError, retryable, sessionExpired, withActionTime } from "./people-api";
import { sameEmail } from "./people-session";
import { toast } from "./toast";
import { track } from "./track";
import { clientLog } from "@/lib/log";
import { tripSettings } from "@/shared/trip-settings";
import { tripReadOnly } from "@/shared/api";

/** Who made the write (their traveler name), so a write re-shown after a reload is still theirs. */
export interface WriteCtx {
  user: string;
}

export interface WriteDef<A, R> {
  /** The optimistic change. Pure: it runs again whenever the confirmed state is refreshed, and after a reload. */
  apply: (s: PeopleState, args: A, ctx: WriteCtx) => PeopleState;
  /** Send it. `key` is the same on every retry: pass `writeHeaders(key)` on a POST or DELETE. */
  send: (args: A, key: string) => Promise<R>;
  /** Fold the server's answer into the confirmed state (default: `apply` again). */
  settle?: (s: PeopleState, args: A, result: R, ctx: WriteCtx) => PeopleState;
  /** The write that undoes this one, worked out from what was shown just before it. null: no Undo once it's sent. */
  inverse?: (args: A, before: PeopleState | null, ctx: WriteCtx) => Inverse | null;
  /** A 404 means it's already done (a delete of something already gone). */
  goneIsDone?: boolean;
  /** Its usage event (default: the kind, no detail). */
  usage?: (args: A) => { name: string; detail?: string };
  /** Every name `usage` can give (default: the kind). Listed in docs/development/write-usage-events.md. */
  usageNames?: readonly string[];
  /** What it changes, for ordering behind a parked write (default: the args' id-like field). */
  entity?: (args: A) => string | undefined;
  /** What its toast is about ("stop:<key>"): the next toast about the same thing takes its place (lib/toast.ts). */
  toastAbout?: (args: A) => string | undefined;
  /** An add showing a temp row: its temp id, replaced by the server's `result.id` in later queued writes. */
  creates?: (args: A) => string | undefined;
  /**
   * Once this write is delivered: a later queued write's args, rewritten to follow from this one's answer (a second edit of one row
   * takes the stamp the first one made as its base), or `later.args` itself when it is not about it. Pure. Only writes not yet sent
   * are passed (they go in order), so nothing already on its way is changed under its key.
   */
  rebase?: (later: { kind: string; args: unknown }, args: A, result: R) => unknown;
  /** Hear this write's own outcome (see the note at the top). Runs outside any screen: it must not throw or wait. */
  onEvent?: (event: WriteEvent, args: A) => void;
}

/** What happened to one queued write. `id` is the entry's id. `gone`: it left storage without this tab hearing why (another tab sent it). */
export type WriteEvent =
  | { type: "added"; id: string }
  | { type: "delivered"; id: string; result?: unknown }
  | { type: "parked"; id: string; reason: Parked["reason"] }
  | { type: "unparked"; id: string }
  | { type: "refused"; id: string; error: unknown }
  | { type: "removed"; id: string; why: "cancelled" | "discarded" | "gone" };

/** A defined write: pass it to `people.write`. */
export interface WriteKind<A, R> {
  readonly kind: string;
  readonly def: WriteDef<A, R>;
}

/** An undo: another write with its arguments. */
export interface Inverse {
  write: WriteKind<unknown, unknown>;
  args: unknown;
}

export interface WriteOptions {
  /**
   * A success toast, shown at once, with Undo when the write can be undone. A string, or `{ sent, queued }`: when
   * the write is only kept on the phone (offline, signed out) the queued text shows instead, by default
   * "Saved on this phone. Sends when you're back online." (U10), so it never claims what hasn't happened.
   */
  toast?: string | { sent: string; queued?: string };
  /** A second button on that toast, before Undo ("Change time" after a stop was added). */
  toastAlso?: { label: string; onClick: () => void };
}

export interface WriteResult<R> {
  /** True when it's waiting on the phone (offline, or the server couldn't take it yet). */
  queued: boolean;
  /** The server's answer, when it was sent. */
  result?: R;
  /** Undo it: cancels it while it's still waiting, else sends the inverse. Undefined when it can't be undone. */
  undo?: () => void;
}

/** Why a write is in the "couldn't be sent" list. `behind`: it waits for an earlier parked write on the same thing. */
export interface Parked {
  at: string;
  reason: "failed" | "late" | "error" | "behind";
  status?: number;
}

/** One stored write. `id` doubles as its idempotency key; `at` is when the person made it. */
export interface QueuedWrite {
  id: string;
  kind: string;
  args: unknown;
  user: string;
  at: string;
  /** Failures in a row (not counting offline). */
  tries?: number;
  /** Set aside: not sent until Retry. */
  parked?: Parked;
  /** The payload format this was stored in (QUEUE_VERSION; missing: 1). A newer one is kept, not read. */
  v?: number;
  /** Not sent before this time (ms since 1970): a stored back-off, read at every flush. */
  notBefore?: number;
}

/** The format this code reads and writes. Raise it only with a reader for the old one, and never reuse a number. */
export const QUEUE_VERSION = 1;
/** Can this code send it? A kind it has not defined, or a newer format, stays in the queue as "needs an update". */
export const readable = (w: QueuedWrite): boolean => registry.has(w.kind) && (w.v ?? 1) <= QUEUE_VERSION;

/** Failures in a row before a write is parked. */
export const MAX_TRIES = 5;
/** A time-bound refusal of a change made at least this long before it was sent is "arrived too late". */
export const LATE_AFTER_MS = 60_000;
const LATE_CODES = new Set(["proposal_closed", "not_today_or_tomorrow"]);

/** The usage event a write records. */
export function usageOf(kind: WriteKind<unknown, unknown>, args: unknown): { name: string; detail?: string } {
  return kind.def.usage?.(args) ?? { name: kind.kind };
}
/** Every usage name the defined writes can record (for the docs test). */
export const usageNames = () => [...new Set([...registry.values()].flatMap((w) => [...(w.def.usageNames ?? (w.def.usage ? [] : [w.kind]))]))].sort();

const ID_FIELDS = ["target_id", "item_id", "stop_key", "changeset_id", "task_id", "id", "date"] as const;
/** What a write is about: its `entity`, else the first id-like field of its args (or of `temp` / `edit`). */
export function entityOf(kind: WriteKind<unknown, unknown> | undefined, args: unknown): string | undefined {
  // A def's `entity` reads args of the shape it knows; a write in another format may not have it, and that must not stop the queue.
  let own: string | undefined;
  try {
    own = kind?.def.entity?.(args);
  } catch {
    own = undefined;
  }
  if (own) return own;
  const a = (args ?? {}) as Record<string, unknown>;
  for (const src of [a, a.temp as Record<string, unknown> | undefined, a.edit as Record<string, unknown> | undefined]) {
    for (const f of ID_FIELDS) if (src && typeof src[f] === "string") return src[f] as string;
  }
  return undefined;
}

/** Replace a temp id with the real one wherever a queued write's args name it. */
export const renameIn = (args: unknown, from: string, to: string): unknown => {
  const text = JSON.stringify(args ?? null);
  return text.includes(from) ? JSON.parse(text.split(from).join(to)) : args;
};

const registry = new Map<string, WriteKind<unknown, unknown>>();

/** Define a queued write (see the note at the top). The kind is stored with the write, so never rename one. */
export function defineWrite<A, R = unknown>(kind: string, def: WriteDef<A, R>): WriteKind<A, R> {
  const w: WriteKind<A, R> = { kind, def };
  registry.set(kind, w as unknown as WriteKind<unknown, unknown>);
  return w;
}

/** An Undo that sends `write` with `args`. */
export const undoWith = <A, R>(write: WriteKind<A, R>, args: A): Inverse => ({ write: write as unknown as WriteKind<unknown, unknown>, args });

/** The idempotency key header (worker/idempotency.ts). */
export const IDEMPOTENCY_HEADER = "x-idempotency-key";
export const writeHeaders = (key: string) => ({ [IDEMPOTENCY_HEADER]: key });

/** The worker accepts 8–64 letters, digits, `-` and `_`. */
export const newWriteId = () => `w-${crypto.randomUUID()}`;

const isQueuedWrite = (x: unknown): x is QueuedWrite =>
  !!x && typeof x === "object" && typeof (x as QueuedWrite).id === "string" && typeof (x as QueuedWrite).kind === "string" && typeof (x as QueuedWrite).user === "string";

/** A server error that isn't retryable but should be retried anyway never exists: 4xx is final. */
const SERVER_RETRY_MS = 30_000;
/** 30 s, 1, 2, 4 min… after the 1st, 2nd, 3rd failure in a row. */
const retryDelay = (tries: number) => Math.min(15 * 60_000, SERVER_RETRY_MS * 2 ** Math.max(0, tries - 1));
/** The longest any wait runs, and the longest a stored `notBefore` is believed (a phone clock set wrong must not hold writes for a day). */
const MAX_BACKOFF_MS = 15 * 60_000;
const backoffMs = (asked?: number) => Math.min(MAX_BACKOFF_MS, Math.max(1_000, asked ?? 60_000));

/**
 * Is `w` about the same thing as `blocker` (same entity), or does it name the temp id of what `blocker` adds? Then it goes after it.
 * A blocker this code can't read (needs an update) has its entity worked out by THIS code's def (or the id-like field of its args
 * when the kind is unknown), which may not be what the newer app meant. That errs towards holding: a write is held that perhaps
 * need not be, never sent ahead of one it should follow. A person can discard what needs an update (`discardNeedsUpdate`) to let it go.
 */
function waitsOn(w: QueuedWrite, blocker: QueuedWrite): boolean {
  const e = entityOf(registry.get(blocker.kind), blocker.args);
  if (!e) return false;
  return e === entityOf(registry.get(w.kind), w.args) || (e.startsWith("tmp-") && JSON.stringify(w.args ?? null).includes(e));
}

/** A traveler who may write (not family, not a preview). */
const writable = (me: Me | null): me is Me => !!me && (me.role ?? "traveler") === "traveler" && !tripReadOnly(me);

type Connection = "loading" | "online" | "offline" | "signed-out";
type Waiter = { resolve: (r: WriteResult<unknown>) => void; reject: (e: unknown) => void; undo?: () => void };

/**
 * The queue for the signed-in traveler, inside PeopleProvider. Overlays go through the same optimistic layer as
 * every other change (`addPending`), so a refresh keeps them on screen until they're sent.
 */
export function useWriteQueue({
  identity,
  identityRef,
  accountGen,
  resets,
  baseRef,
  pending,
  addPending,
  dropPending,
  confirm,
  connection,
  syncedAt,
  setConnection,
  refreshRef,
  onChain,
}: {
  identity: Me | null;
  identityRef: RefObject<Me | null>;
  accountGen: RefObject<number>;
  resets: RefObject<Record<string, () => void>>;
  baseRef: RefObject<PeopleState | null>;
  pending: RefObject<Map<number, (s: PeopleState) => PeopleState>>;
  addPending: (fn: (s: PeopleState) => PeopleState) => number;
  dropPending: (k: number) => void;
  confirm: (fn: (s: PeopleState) => PeopleState, gen: number) => void;
  connection: Connection;
  /** Bumped by every successful sync: a good moment to send. */
  syncedAt: string | null;
  setConnection: (c: Connection) => void;
  refreshRef: RefObject<() => Promise<void>>;
  /** The outbox chain (people-sync.ts): queue storage is ordered with the spend outbox and sign-out's delete. */
  onChain: <T>(run: () => Promise<T>) => Promise<T>;
}) {
  const [writes, setWrites] = useState<QueuedWrite[]>([]);
  const entries = useRef<QueuedWrite[]>([]);
  /** Entry id -> its optimistic overlay's key in `pending`. */
  const overlays = useRef(new Map<string, number>());
  const waiters = useRef(new Map<string, Waiter>());
  /** Writes storage refused while online: sent from memory, never stored. */
  const memoryOnly = useRef(new Map<string, QueuedWrite>());
  /** Undone before they were sent. */
  const cancelled = useRef(new Set<string>());
  /** Shown but not stored yet: a read of the queue meanwhile mustn't take them off the screen. */
  const staging = useRef(new Set<string>());
  /** Entries whose owner has heard `added`, with what is needed to tell it how they ended. */
  const announced = useRef(new Map<string, QueuedWrite>());
  /** Entries seen in a stored read: one that later leaves storage unheard went somewhere else (another tab). */
  const seenStored = useRef(new Set<string>());
  /** Entries already logged as held, so a flush every few seconds does not repeat itself. */
  const heldLogged = useRef(new Set<string>());
  const inFlight = useRef<string | null>(null);
  const flushing = useRef(false);
  const flushAgain = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionRef = useRef(connection);
  connectionRef.current = connection;


  /** What's on screen now: the confirmed state with every optimistic change on top. */
  const shown = useCallback((): PeopleState | null => {
    let s = baseRef.current;
    if (s) for (const fn of pending.current.values()) s = fn(s);
    return s;
  }, [baseRef, pending]);

  const publish = useCallback((list: QueuedWrite[]) => {
    entries.current = list;
    setWrites(list);
  }, []);

  /** Tell a write's owner what happened to it. */
  const emit = useCallback((w: { kind: string; args: unknown }, event: WriteEvent) => {
    try {
      registry.get(w.kind)?.def.onEvent?.(event, w.args);
    } catch (e) {
      clientLog.warn("client.storage_failed", { store: "writes", op: "write" }, { err: e });
    }
    if (event.type === "delivered" || event.type === "refused" || event.type === "removed") announced.current.delete(event.id);
  }, []);
  const announce = useCallback(
    (w: QueuedWrite) => {
      // Its owner is told nothing about a write this code cannot read: the owner's `onEvent` reads the args it knows.
      if (announced.current.has(w.id) || !readable(w)) return;
      announced.current.set(w.id, w);
      emit(w, { type: "added", id: w.id });
      if (w.parked) emit(w, { type: "parked", id: w.id, reason: w.parked.reason });
    },
    [emit],
  );

  const overlay = useCallback(
    (w: QueuedWrite) => {
      const kind = registry.get(w.kind);
      // A write in a format this code does not read is not shown: `apply` was written for the formats it reads (A14, Q.11).
      if (!kind || !readable(w) || overlays.current.has(w.id)) return;
      overlays.current.set(w.id, addPending((s) => kind.def.apply(s, w.args, { user: w.user })));
    },
    [addPending],
  );
  const unoverlay = useCallback(
    (id: string) => {
      const k = overlays.current.get(id);
      overlays.current.delete(id);
      if (k !== undefined) dropPending(k);
    },
    [dropPending],
  );

  /** Match memory to `list` (what's stored, plus writes kept only in memory): overlays for new ones, none for gone ones. */
  const adopt = useCallback(
    (list: QueuedWrite[]) => {
      const all = [...list.filter((w) => !cancelled.current.has(w.id)), ...[...memoryOnly.current.values()].filter((w) => !list.some((x) => x.id === w.id))];
      const ids = new Set(all.map((w) => w.id));
      for (const w of list) seenStored.current.add(w.id);
      for (const id of [...overlays.current.keys()]) if (!ids.has(id) && id !== inFlight.current && !staging.current.has(id)) unoverlay(id);
      for (const w of all) overlay(w);
      for (const [id, w] of [...announced.current]) if (!ids.has(id) && seenStored.current.has(id) && id !== inFlight.current && !staging.current.has(id)) emit(w, { type: "removed", id, why: "gone" });
      for (const w of all) if (!staging.current.has(w.id)) announce(w);
      publish(all);
      return all;
    },
    [overlay, unoverlay, publish, announce, emit],
  );

  /** Change this account's stored queue, after any outbox write already waiting. */
  const persist = useCallback(
    (email: string, f: (list: QueuedWrite[]) => QueuedWrite[]) =>
      onChain(async () => {
        if (!sameEmail(identityRef.current?.email, email)) throw new Error("The account changed; leaving its queue alone");
        // Something stored in a shape this code does not know (a newer app) is not ours to drop: it goes back as it was.
        return updateOutbox<unknown>(email, (stored) => [...f(stored.filter(isQueuedWrite)), ...stored.filter((x) => !isQueuedWrite(x))], "writes") as Promise<QueuedWrite[]>;
      }),
    [onChain, identityRef],
  );
  const read = useCallback(
    (email: string) => onChain(() => loadOutboxState<unknown>(email, "writes")).then(({ ops, degraded }) => ({ list: ops.filter(isQueuedWrite), degraded })),
    [onChain],
  );

  const settleWaiter = useCallback((id: string, r: WriteResult<unknown> | { error: unknown }) => {
    const w = waiters.current.get(id);
    if (!w) return;
    waiters.current.delete(id);
    if ("error" in r) w.reject(r.error);
    else w.resolve({ ...r, undo: w.undo });
  }, []);
  /** The queue stopped (offline, server trouble): whoever is waiting hears it's kept on the phone. */
  const releaseWaiters = useCallback(() => {
    for (const id of [...waiters.current.keys()]) settleWaiter(id, { queued: true });
  }, [settleWaiter]);

  const flushRef = useRef<() => Promise<void>>(async () => {});
  const schedule = useCallback((ms: number) => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => void flushRef.current(), ms);
  }, []);

  /** Change one stored entry (and its in-memory copy), then show the new list. */
  const update = useCallback(
    async (email: string, id: string, f: (w: QueuedWrite) => QueuedWrite) => {
      const mem = memoryOnly.current.get(id);
      if (mem) memoryOnly.current.set(id, f(mem));
      await persist(email, (l) => l.map((w) => (w.id === id ? f(w) : w))).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "write" }, { err: e }));
      publish(entries.current.map((w) => (w.id === id ? f(w) : w)));
    },
    [persist, publish],
  );

  /** Set a write aside (kept, still shown) in the "couldn't be sent" list. */
  const park = useCallback(
    async (email: string, w: QueuedWrite, why: Omit<Parked, "at">, e?: unknown, tries = w.tries ?? 0) => {
      if (why.reason !== "behind")
        clientLog.warn("client.write_failed", { kind: w.kind, status: why.status, reason: why.reason, tries }, { err: e, ref: e instanceof ApiError ? e.requestId : undefined });
      await update(email, w.id, (x) => ({ ...x, tries, parked: { ...why, at: new Date().toISOString() } }));
      emit(w, { type: "parked", id: w.id, reason: why.reason });
      settleWaiter(w.id, { queued: true });
    },
    [update, settleWaiter, emit],
  );

  /** Send waiting writes, oldest first, while the server takes them. Parked ones are skipped (see the header). */
  const flush = useCallback(async () => {
    if (flushing.current) {
      flushAgain.current = true;
      return;
    }
    const me = identityRef.current;
    if (!writable(me) || connectionRef.current !== "online") return;
    const email = me.email;
    const gen = accountGen.current;
    flushing.current = true;
    const run = async () => {
      for (;;) {
        if (gen !== accountGen.current || connectionRef.current !== "online") return releaseWaiters();
        // What's stored now (another tab may have sent or added some), plus anything kept only in memory.
        let list: QueuedWrite[];
        try {
          const stored = await read(email);
          list = stored.degraded ? entries.current : stored.list;
        } catch {
          list = entries.current;
        }
        if (gen !== accountGen.current) return;
        list = adopt(list);
        // The oldest write this code can send. Parked ones are skipped; so are ones it can't read (kept, see the header)
        // and any write about the same thing as one of those.
        const unreadable: QueuedWrite[] = [];
        const next = ((): QueuedWrite | undefined => {
        for (const w of list) {
          if (!readable(w)) {
            unreadable.push(w);
            if (!heldLogged.current.has(w.id)) {
              heldLogged.current.add(w.id);
              clientLog.warn("client.write_held", { kind: w.kind, reason: registry.has(w.kind) ? "newer_version" : "unknown_kind" });
            }
            continue;
          }
          if (w.parked) continue;
          if (unreadable.some((h) => waitsOn(w, h))) continue;
          return w;
        }
        return undefined;
        })();
        if (!next) return;
        // A stored back-off: nothing goes before it, whoever asked (a new write, a refresh, an earlier flush asking again).
        // No wait set here is longer than MAX_BACKOFF_MS, so one further off was set while the clock was ahead (since put right):
        // it is not believed, and the write is due now rather than held (with everything behind it) until that clock time.
        const wait = (next.notBefore ?? 0) - Date.now();
        if (wait > 0 && wait <= MAX_BACKOFF_MS) {
          schedule(wait);
          return releaseWaiters();
        }
        const kind = registry.get(next.kind) as WriteKind<unknown, unknown>;
        const ctx = { user: next.user };
        /** Take `next` off the queue. `follow`: the later writes' args rewritten from its answer, stored in the same step. */
        const drop = async (follow?: (w: QueuedWrite) => unknown) => {
          memoryOnly.current.delete(next.id);
          cancelled.current.delete(next.id);
          const changed = new Set<string>();
          const redo = (w: QueuedWrite): QueuedWrite => {
            // A write in a format this code does not read is never rewritten (Q.11): it stays as stored until an app that reads it.
            if (!follow || w.id === next.id || !readable(w)) return w;
            const args = follow(w);
            if (args === w.args) return w;
            changed.add(w.id);
            return { ...w, args };
          };
          await persist(email, (l) => l.filter((w) => w.id !== next.id).map(redo)).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "tidy" }, { err: e }));
          for (const [id, w] of memoryOnly.current) memoryOnly.current.set(id, redo(w));
          if (gen !== accountGen.current) return;
          const list = entries.current.filter((w) => w.id !== next.id).map(redo);
          // A rewritten write shows its new args.
          for (const w of list) {
            if (!changed.has(w.id)) continue;
            unoverlay(w.id);
            overlay(w);
          }
          publish(list);
        };
        if (cancelled.current.has(next.id)) {
          await drop();
          continue;
        }
        // About the same thing as a parked write (or naming its temp id): wait with it, in order.
        const behind = list.slice(0, list.indexOf(next)).some((w) => w.parked && waitsOn(next, w));
        if (behind) {
          await park(email, next, { reason: "behind" });
          continue;
        }
        inFlight.current = next.id;
        try {
          let result: unknown;
          let failure: { e: unknown } | null = null;
          try {
            result = await withActionTime(next.at, () => kind.def.send(next.args, next.id));
          } catch (e) {
            if (!(kind.def.goneIsDone && e instanceof ApiError && e.status === 404 && e.fromWorker)) failure = { e };
          }
          if (gen !== accountGen.current) return;
          if (failure) {
            const e = failure.e;
            const status = e instanceof ApiError ? e.status : undefined;
            if (!(e instanceof ApiError)) {
              // The app itself couldn't send it (a stored shape this version doesn't understand): set it aside.
              await park(email, next, { reason: "error" }, e);
              continue;
            }
            if (retryable(e)) {
              if (sessionExpired(e)) {
                setConnection("signed-out");
                return releaseWaiters();
              }
              if (e.status === 0) {
                setConnection("offline");
                return releaseWaiters();
              }
              const tries = (next.tries ?? 0) + 1;
              if (tries >= MAX_TRIES) {
                await park(email, next, { reason: "failed", status }, e, tries);
                continue;
              }
              const delay = e.status === 429 ? backoffMs(e.retryAfterMs) : retryDelay(tries);
              await update(email, next.id, (w) => ({ ...w, tries, notBefore: Date.now() + delay }));
              schedule(delay);
              return releaseWaiters();
            }
            if (e.code && LATE_CODES.has(e.code) && Date.now() - Date.parse(next.at) > LATE_AFTER_MS) {
              // Made offline in time, refused because it arrived late: kept and shown, never silently undone.
              await park(email, next, { reason: "late", status }, e);
              continue;
            }
            // Refused for good: take the change back off the screen and say so.
            clientLog.warn("client.write_refused", { kind: next.kind, status }, { err: e, ref: e.requestId });
            unoverlay(next.id);
            await drop();
            emit(next, { type: "refused", id: next.id, error: e });
            toast.error(friendlyError(e));
            settleWaiter(next.id, { error: e });
            // Gone, or changed meanwhile (409): show what is there now.
            if (e.status === 404 || e.status === 409) void refreshRef.current();
            continue;
          }
          // Swap the overlay for the confirmed change in one step, so nothing flickers.
          const k = overlays.current.get(next.id);
          overlays.current.delete(next.id);
          if (k !== undefined) pending.current.delete(k);
          const settle = kind.def.settle;
          confirm(settle && result !== undefined ? (s) => settle(s, next.args, result, ctx) : (s) => kind.def.apply(s, next.args, ctx), gen);
          // The writes behind it follow from its answer, in the same stored step that takes it off the queue: an add that showed a
          // temp row gives later writes that name it the real row (R8), and a write may chain later ones to its answer (`rebase`, H.9).
          const temp = kind.def.creates?.(next.args);
          const real = (result as { id?: unknown } | undefined)?.id;
          const renames = !!temp && typeof real === "string" && real !== temp;
          const rebase = kind.def.rebase;
          await drop(
            renames || (rebase && result !== undefined)
              ? (w) => {
                  const args = renames ? renameIn(w.args, temp as string, real as string) : w.args;
                  return rebase && result !== undefined && readable(w) ? rebase({ kind: w.kind, args }, next.args, result) : args;
                }
              : undefined,
          );
          emit(next, { type: "delivered", id: next.id, result });
          settleWaiter(next.id, { queued: false, result });
        } catch (e) {
          // Folding in the answer failed after the server took it: keep going, it's on the server.
          clientLog.warn("client.write_failed", { kind: next.kind, reason: "error", tries: next.tries ?? 0 }, { err: e });
          await drop();
          emit(next, { type: "delivered", id: next.id });
          settleWaiter(next.id, { queued: false });
        } finally {
          inFlight.current = null;
        }
      }
    };
    try {
      // One tab sends at a time (Web Locks where available).
      const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
      if (locks) {
        const got = await locks.request(`${tripSettings().storagePrefix}:write-flush:${email.toLowerCase()}`, { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          await run();
          return true;
        });
        if (!got) {
          releaseWaiters();
          schedule(3_000);
        }
      } else await run();
    } finally {
      flushing.current = false;
      if (flushAgain.current) {
        flushAgain.current = false;
        if (gen === accountGen.current) void flushRef.current();
      }
    }
  }, [identityRef, accountGen, read, adopt, persist, publish, confirm, pending, unoverlay, overlay, settleWaiter, releaseWaiters, setConnection, schedule, refreshRef, park, update, emit]);
  flushRef.current = flush;

  /** Take a write back: still waiting, it's simply dropped; already sent (or sending), its inverse goes in the queue. */
  const undoRef = useRef<(id: string, inverse: Inverse | null, usage: string) => void>(() => {});

  const write = useCallback(
    async <A, R>(kind: WriteKind<A, R>, args: A, opts?: WriteOptions & { undoOf?: string }): Promise<WriteResult<R>> => {
      const me = identityRef.current;
      const gen = accountGen.current;
      if (!writable(me)) throw new Error("Read-only");
      // Usage event (docs/development/write-usage-events.md): an Undo counts as the original's name with detail "undo".
      const usage = usageOf(kind as unknown as WriteKind<unknown, unknown>, args);
      if (opts?.undoOf) track(opts.undoOf, { detail: "undo" });
      else track(usage.name, usage.detail ? { detail: usage.detail } : undefined);
      const email = me.email;
      const ctx = { user: me.name };
      const entry: QueuedWrite = { id: newWriteId(), kind: kind.kind, args, user: me.name, at: new Date().toISOString(), v: QUEUE_VERSION };
      if (!registry.has(kind.kind)) registry.set(kind.kind, kind as unknown as WriteKind<unknown, unknown>);
      const inverse = kind.def.inverse?.(args, shown(), ctx) ?? null;
      const undo = () => undoRef.current(entry.id, inverse, opts?.undoOf ?? usage.name);
      // On screen at once.
      overlays.current.set(entry.id, addPending((s) => kind.def.apply(s, args, ctx)));
      staging.current.add(entry.id);
      try {
        await persist(email, (list) => [...list.filter((w) => w.id !== entry.id), entry]);
      } catch (storageError) {
        staging.current.delete(entry.id);
        if (gen !== accountGen.current) throw storageError;
        if (connectionRef.current !== "online") {
          unoverlay(entry.id);
          toast.error(t.people.saveOfflineFailed);
          throw storageError;
        }
        // Online: send it from memory (it just won't survive a reload).
        clientLog.warn("client.storage_failed", { store: "writes", op: "write" }, { err: storageError });
        memoryOnly.current.set(entry.id, entry);
      }
      staging.current.delete(entry.id);
      if (gen !== accountGen.current) {
        unoverlay(entry.id);
        throw new Error("The account changed");
      }
      if (!entries.current.some((w) => w.id === entry.id)) publish([...entries.current, entry]);
      announce(entry);
      const done = new Promise<WriteResult<unknown>>((resolve, reject) => waiters.current.set(entry.id, { resolve, reject, undo }));
      if (opts?.toast) {
        const text = typeof opts.toast === "string" ? { sent: opts.toast } : opts.toast;
        // Only kept on the phone (offline, signed out): say that, not what hasn't happened yet (U10).
        // "loading" isn't offline: the write goes as soon as the account is confirmed, so it keeps its own words.
        const kept = connectionRef.current === "offline" || connectionRef.current === "signed-out";
        const message = kept ? (text.queued ?? t.people.queuedWrite) : text.sent;
        // Undo only when it can do something: there is a write to send back, or this one is still waiting here to be dropped.
        const action = inverse || connectionRef.current !== "online" ? { label: t.common.undo, onClick: undo } : undefined;
        const about = kind.def.toastAbout?.(args);
        if (opts.toastAlso || about) toast({ message, tone: "success", action, also: opts.toastAlso, about });
        else toast.success(message, action);
      }
      if (connectionRef.current === "online") void flush();
      else settleWaiter(entry.id, { queued: true });
      return done as Promise<WriteResult<R>>;
    },
    [identityRef, accountGen, shown, addPending, persist, unoverlay, publish, settleWaiter, flush, announce],
  );

  undoRef.current = (id, inverse, usage) => {
    const me = identityRef.current;
    const waiting = entries.current.some((w) => w.id === id) && inFlight.current !== id;
    if (waiting && writable(me)) {
      track(usage, { detail: "undo" });
      const gone = entries.current.find((w) => w.id === id);
      if (gone) emit(gone, { type: "removed", id, why: "cancelled" });
      cancelled.current.add(id);
      memoryOnly.current.delete(id);
      unoverlay(id);
      publish(entries.current.filter((w) => w.id !== id));
      settleWaiter(id, { queued: true });
      void persist(me.email, (l) => l.filter((w) => w.id !== id)).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "tidy" }, { err: e }));
      return;
    }
    if (inverse) void write(inverse.write, inverse.args, { undoOf: usage }).catch(() => {});
  };

  /** Retry: every parked write goes back in the queue, in order, with its count reset. */
  const retryParked = useCallback(async () => {
    const me = identityRef.current;
    if (!writable(me)) return;
    const ids = new Set(entries.current.filter((w) => w.parked && readable(w)).map((w) => w.id));
    if (!ids.size) return;
    const clear = (w: QueuedWrite): QueuedWrite => (ids.has(w.id) ? { ...w, parked: undefined, tries: 0, notBefore: undefined } : w);
    for (const w of entries.current) if (ids.has(w.id)) emit(w, { type: "unparked", id: w.id });
    for (const [id, w] of memoryOnly.current) memoryOnly.current.set(id, clear(w));
    await persist(me.email, (l) => l.map(clear)).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "write" }, { err: e }));
    publish(entries.current.map(clear));
    void flushRef.current();
  }, [identityRef, persist, publish, emit]);

  /** Discard: every parked write is dropped and its change taken back off the screen. */
  const discardParked = useCallback(async () => {
    const me = identityRef.current;
    if (!writable(me)) return;
    const ids = new Set(entries.current.filter((w) => w.parked && readable(w)).map((w) => w.id));
    if (!ids.size) return;
    for (const w of entries.current) if (ids.has(w.id)) emit(w, { type: "removed", id: w.id, why: "discarded" });
    for (const id of ids) {
      unoverlay(id);
      memoryOnly.current.delete(id);
    }
    await persist(me.email, (l) => l.filter((w) => !ids.has(w.id))).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "tidy" }, { err: e }));
    publish(entries.current.filter((w) => !ids.has(w.id)));
  }, [identityRef, persist, publish, unoverlay, emit]);

  /**
   * Discard what needs an update: every write this code can't send (an unknown kind, a newer format) is dropped, so it no
   * longer holds the writes about the same thing behind it (after an app rollback, or a kind that was removed, it would wait
   * for ever). None of them was shown on screen or reported to its owner, so there is nothing to take back. Then the queue goes on.
   */
  const discardNeedsUpdate = useCallback(async () => {
    const me = identityRef.current;
    if (!writable(me)) return;
    const ids = new Set(entries.current.filter((w) => !readable(w)).map((w) => w.id));
    if (!ids.size) return;
    // No `removed` event: its owner never heard of it (announce), and would read args it may not know.
    for (const id of ids) {
      unoverlay(id);
      memoryOnly.current.delete(id);
      heldLogged.current.delete(id);
    }
    await persist(me.email, (l) => l.filter((w) => !ids.has(w.id))).catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "tidy" }, { err: e }));
    publish(entries.current.filter((w) => !ids.has(w.id)));
    void flushRef.current();
  }, [identityRef, persist, publish, unoverlay]);

  // This account's waiting writes, shown again after a reload (before the server answers).
  const email = writable(identity) ? identity.email : null;
  useEffect(() => {
    if (!email) return;
    let live = true;
    const gen = accountGen.current;
    read(email)
      .then(({ list }) => {
        if (!live || gen !== accountGen.current || !sameEmail(identityRef.current?.email, email)) return;
        adopt(list);
        if (connectionRef.current === "online") void flushRef.current();
      })
      .catch((e) => clientLog.warn("client.storage_failed", { store: "writes", op: "read" }, { err: e }));
    return () => {
      live = false;
    };
  }, [email, read, adopt, accountGen, identityRef]);

  // Back online, the account confirmed, or any successful sync: send what's waiting.
  useEffect(() => {
    if (connection === "online" && syncedAt && entries.current.length) void flushRef.current();
  }, [connection, syncedAt]);

  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );

  // A new account (or signing out): nothing of the old one's may send or show. Its stored queue stays with it.
  useLayoutEffect(() => {
    resets.current.writes = () => {
      overlays.current.clear(); // `pending` itself is cleared by the overlay reset
      memoryOnly.current.clear();
      cancelled.current.clear();
      staging.current.clear();
      announced.current.clear();
      seenStored.current.clear();
      heldLogged.current.clear();
      inFlight.current = null;
      for (const id of [...waiters.current.keys()]) settleWaiter(id, { queued: true }); // still stored for that account
      if (retryTimer.current) clearTimeout(retryTimer.current);
      entries.current = [];
      setWrites([]);
    };
  }, [resets, settleWaiter]);

  /** Stored writes this code can't send (a newer app wrote them): kept, shown as "needs an update". */
  const needsUpdate = useMemo(() => writes.filter((w) => !readable(w)), [writes]);
  return { writes, needsUpdate, write, flush, retryParked, discardParked, discardNeedsUpdate };
}
