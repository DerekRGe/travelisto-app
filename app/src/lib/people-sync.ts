/**
 * Keeping this device in step with the server (M3, M4, H2, H3):
 *   - the confirmed state with optimistic changes laid over it (`useConfirmedState`),
 *   - the per-account expense outbox: durable, exact revisions, one request per spend, one flushing tab,
 *     bounded 429 backoff (`useExpenseOutbox`),
 *   - refreshing /api/me + /api/state against the account generation, and polling (`useRefresh`).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Expense, Me, NewExpense, PeopleState } from "@/shared/api";
import { t } from "@/i18n";
import { notePlanPublished, notifyContentAudience } from "./content-urls";
import { forgetJournal } from "./journal";
import { clearPrivateOfflineData } from "./offline";
import { deleteOutbox, loadOutboxState, loadOutboxStrict, updateOutbox } from "./outbox-store";
import { ApiError, api, notOnTrip, retryable, STORAGE_UNAVAILABLE, sessionExpired } from "./people-api";
import { cacheKey, clearPrivateSession, now, readCache, readIdentity, sameEmail, writeCache, writeIdentity } from "./people-session";
import { asRow } from "./spend-wire";
import { toast } from "./toast";
import { tripSettings } from "@/shared/trip-settings";
import { clientLog } from "@/lib/log";

export type Connection = "loading" | "online" | "offline" | "signed-out";

// ---- expense outbox: spends entered without a connection, sent in order when back online ----
// Stored durably per account in IndexedDB (outbox-store.ts). A save only counts once it's committed.
// Every queued op carries an immutable revision id (`rev`): the flush acknowledges exactly the revision
// it sent, so a newer edit queued meanwhile is never removed with it. Ops the server refused for good
// stay on the phone marked `failed` (shown on Spend: retry or discard), instead of being deleted.
// `awaiting`: a direct write staged before it was sent (its tab may still be waiting for the answer).
// `conflict`: another device changed or deleted it first (F09). It waits for an explicit choice; retrying the same revision can't help.
export type FailedInfo = { at: string; status: number; error: string; awaiting?: boolean; tab?: string; conflict?: ExpenseConflict };
// `replaces`: the older queued ops of the same spend a staged direct write replaced, kept until it's
// answered so a refusal can put them back (as failed) instead of losing them.
// `base`: the server version this edit started from (0 for a new spend); undefined when the row is too old to have one.
export type OutboxOp = ({ op: "put"; id: string; body: NewExpense; row: Expense } | { op: "delete"; id: string }) & { rev: string; base?: number; failed?: FailedInfo; replaces?: OutboxOp[]; /** sent, but the answer never came: it may have landed */ uncertain?: boolean };
export type ExpenseConflict = "changed" | "deleted";
/** A 409 that means someone else got there first, or undefined for any other refusal. */
export const expenseConflict = (e: unknown): ExpenseConflict | undefined =>
  e instanceof ApiError && e.status === 409 ? (e.code === "expense_conflict" ? "changed" : e.code === "expense_deleted" ? "deleted" : undefined) : undefined;
/** The request got no answer from the worker, so it may have landed. An error the worker sent itself means it didn't. */
export const noAnswer = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || !e.fromWorker;
/** The headers that say which revision this is and what it was based on. */
export const expenseHeaders = (o: { rev: string; base?: number }) => ({ "x-expense-revision": o.rev, ...(o.base === undefined ? {} : { "x-expense-base-version": String(o.base) }) });
/** This tab, for telling its staged direct writes from other tabs'. */
export const TAB_ID = `t-${Math.random().toString(36).slice(2, 10)}`;
/** Another tab's staged direct write isn't listed as failed until it's this old (its answer may still come). */
export const AWAITING_GRACE_MS = 2 * 60_000;
/** A staged direct write that may still be in flight in another tab. */
export const awaitingElsewhere = (o: OutboxOp, at = Date.now()) =>
  !!o.failed?.awaiting && o.failed.tab !== TAB_ID && at - Date.parse(o.failed.at) < AWAITING_GRACE_MS;
/** The server already has what this staged direct write would do (it landed; its answer was lost). */
export function settledByServer(o: OutboxOp, rows: readonly Expense[] | undefined): boolean {
  if (!o.failed?.awaiting || !rows) return false;
  const server = rows.find((r) => r.id === o.id);
  if (o.op === "delete") return !server;
  if (!server) return false;
  return Object.entries(asRow(o.body)).every(([k, v]) => v === undefined || JSON.stringify(server[k as keyof Expense]) === JSON.stringify(v));
}
/** A queued spend (or deletion) the server refused. Retry it, open it to correct it, or discard it. */
export type FailedExpense = { rev: string; id: string; op: "put" | "delete"; row?: Expense } & FailedInfo;
export const newRev = () => `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/** FNV-1a, for a revision id that's the same in every tab. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
/** Ops saved by older versions have no `rev`: give them one derived from their position and content, so every tab migrating the same queue agrees. */
function migrateOutbox(raw: unknown): { ops: OutboxOp[]; changed: boolean } {
  if (!Array.isArray(raw)) return { ops: [], changed: raw != null };
  let changed = false;
  const ops: OutboxOp[] = [];
  for (const o of raw as Partial<OutboxOp>[]) {
    if (!o || typeof o.id !== "string" || (o.op !== "put" && o.op !== "delete")) {
      changed = true;
      continue;
    }
    if (typeof o.rev === "string" && o.rev) ops.push(o as OutboxOp);
    else {
      changed = true;
      ops.push({ ...(o as OutboxOp), rev: `legacy-${ops.length}-${hash(JSON.stringify(o))}` });
    }
  }
  return { ops, changed };
}
/** The worker accepts ex- + 6–24 lowercase letters/digits; the client picks it so retries are idempotent. */
export const newExpenseId = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "ex-" + Array.from(b, (x) => (x % 36).toString(36)).join("");
};
const sortExpenses = (list: Expense[]) => list.sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
/** Server rows with this phone's unsent puts and deletes applied on top (refused ops are left out: they're listed separately). */
export function applyOutbox(rows: Expense[], ops: OutboxOp[]): Expense[] {
  const map = new Map(rows.map((r) => [r.id, r]));
  for (const o of ops) {
    if (o.failed) continue;
    if (o.op === "put") map.set(o.id, o.row);
    else map.delete(o.id);
  }
  return sortExpenses([...map.values()]);
}
export const withExpenseRow = (s: PeopleState, row: Expense): PeopleState => ({ ...s, expenses: [row, ...(s.expenses ?? []).filter((x) => x.id !== row.id)] });
export const withoutExpense = (s: PeopleState, id: string): PeopleState => ({ ...s, expenses: (s.expenses ?? []).filter((x) => x.id !== id) });
/** 429 without Retry-After: 5 s, doubling, at most 5 min. Retry-After itself is honoured between 1 s and 15 min. */
const backoffMs = (streak: number, asked?: number) => Math.min(15 * 60_000, Math.max(1_000, asked ?? Math.min(5 * 60_000, 5_000 * 2 ** streak)));

export type Patch = (s: PeopleState) => PeopleState;
/** How soon to look again when another tab held the outbox flush lock. */
const FLUSH_LOCK_RETRY_MS = 3_000;

type AccountRefs = {
  identityRef: RefObject<Me | null>;
  accountGen: RefObject<number>;
  resets: RefObject<Record<string, () => void>>;
};

/** What the server confirmed, with this device's optimistic changes shown on top. */
export function useConfirmedState({ identityRef, accountGen, resets }: AccountRefs) {
  const [state, setState] = useState<PeopleState | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  // ---- confirmed state + optimistic overlay (M3). `base` is what the server confirmed (refreshes plus
  // mutations confirmed since); `pending` are optimistic changes still waiting for an answer. What's shown
  // is base with pending applied on top, so a refresh mid-mutation keeps the optimistic row, and a
  // failure reverts only its own change. `settled` re-applies confirmed changes over a refresh that was
  // read before they were saved.
  const baseRef = useRef<PeopleState | null>(null);
  const pending = useRef(new Map<number, Patch>());
  const pendingSeq = useRef(0);
  const settled = useRef<{ seq: number; fn: Patch }[]>([]);
  const settleSeq = useRef(0);

  const setBase = useCallback((next: PeopleState | null, persist = true) => {
    baseRef.current = next;
    let shown = next;
    if (shown) for (const fn of pending.current.values()) shown = fn(shown);
    stateRef.current = shown;
    setState(shown);
    const email = identityRef.current?.email;
    if (persist && next && email && sameEmail(next.me.email, email)) {
      try {
        writeCache(email, next);
      } catch {
        // Live server data remains usable even when local caching is disabled.
      }
    }
  }, [identityRef]);
  const addPending = useCallback(
    (fn: Patch) => {
      const k = ++pendingSeq.current;
      pending.current.set(k, fn);
      setBase(baseRef.current, false);
      return k;
    },
    [setBase],
  );
  const dropPending = useCallback(
    (k: number) => {
      if (pending.current.delete(k)) setBase(baseRef.current, false);
    },
    [setBase],
  );
  /** A change the server confirmed: apply it to the confirmed state (and remember it for refreshes already in flight). */
  const confirm = useCallback(
    (fn: Patch, gen: number) => {
      if (gen !== accountGen.current) return;
      settled.current.push({ seq: ++settleSeq.current, fn });
      if (baseRef.current) setBase(fn(baseRef.current));
    },
    [setBase, accountGen],
  );
  // Registered once, before any effect can switch the account (see useAccountSession).
  useLayoutEffect(() => {
    resets.current.overlay = () => {
      pending.current.clear();
      settled.current = [];
    };
  }, [resets]);

  return { state, baseRef, pending, settled, settleSeq, setBase, addPending, dropPending, confirm };
}

/** Spends saved on this phone and sent in order when the server can take them. */
export function useExpenseOutbox({
  identityRef,
  accountGen,
  resets,
  confirm,
  setConnection,
}: AccountRefs & { confirm: (fn: Patch, gen: number) => void; setConnection: (c: Connection) => void }) {
  const [outbox, setOutboxState] = useState<OutboxOp[]>([]);
  const outboxRef = useRef(outbox);
  outboxRef.current = outbox;
  const directInFlight = useRef(new Set<string>());
  const beginDirect = useCallback((rev: string) => { directInFlight.current.add(rev); }, []);
  const endDirect = useCallback((rev: string) => {
    directInFlight.current.delete(rev);
    setOutboxState([...outboxRef.current]);
  }, []);

  /**
   * Whether this tab's last read of the durable queue succeeded (a load or an update). A direct write may
   * skip staging only then, and only for a spend with nothing queued in what it read.
   */
  const queueReadable = useRef(false);
  /** Confirmed direct writes whose cleanup failed: this tab need not replay them. */
  const supersededRevs = useRef(new Set<string>());
  const retryAt = useRef(0);
  const rateLimitStreak = useRef(0);

  // Outbox reads and writes run one at a time, so two quick offline saves can't overwrite each other.
  const outboxChain = useRef<Promise<unknown>>(Promise.resolve());
  const onOutboxChain = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const p = outboxChain.current.then(run);
    outboxChain.current = p.catch(() => {});
    return p;
  }, []);
  /** Change this account's outbox; resolves once it's durably stored, rejects (unchanged) if storage refused it or the account changed. */
  const setOutbox = useCallback(
    (f: (ops: OutboxOp[]) => OutboxOp[], forEmail?: string) =>
      onOutboxChain(async () => {
        const email = identityRef.current?.email;
        if (!email) throw new Error("Can't save offline without a confirmed account");
        if (forEmail && !sameEmail(forEmail, email)) throw new Error("The account changed; leaving its outbox alone");
        // Applied to what's stored now (another tab may have changed it), in one transaction.
        const next = await updateOutbox<unknown>(email, (stored) => f(migrateOutbox(stored).ops)) as OutboxOp[];
        if (!sameEmail(identityRef.current?.email, email)) return;
        queueReadable.current = true;
        for (const r of supersededRevs.current) if (!next.some((o) => o.rev === r)) supersededRevs.current.delete(r);
        outboxRef.current = next;
        setOutboxState(next);
      }),
    [onOutboxChain, identityRef],
  );
  /** Load an account's stored outbox into memory (after any pending writes), giving older ops their revision ids. */
  const loadQueued = useCallback(
    (email: string | null | undefined, strict = false) =>
      onOutboxChain(async () => {
        let loaded: { ops: unknown[]; degraded: boolean };
        try {
          loaded = email ? (strict ? { ops: await loadOutboxStrict<unknown>(email), degraded: false } : await loadOutboxState<unknown>(email)) : { ops: [], degraded: false };
        } catch (e) {
          if (sameEmail(identityRef.current?.email ?? null, email ?? null)) queueReadable.current = false;
          throw e;
        }
        if (sameEmail(identityRef.current?.email ?? null, email ?? null)) queueReadable.current = !!email && !loaded.degraded;
        let { ops: queued, changed } = migrateOutbox(loaded.ops);
        if (loaded.degraded) {
          // IndexedDB couldn't be read: no flush can send these, so don't show them as pending. List what
          // this tab last read (or the fallback copy) as failed, with retry (which re-reads storage).
          const known = sameEmail(identityRef.current?.email ?? null, email ?? null) && outboxRef.current.length ? outboxRef.current : queued;
          queued = unreadable(known);
          changed = false;
        }
        if (email && changed) {
          try {
            queued = await updateOutbox<unknown>(email, (stored) => migrateOutbox(stored).ops) as OutboxOp[];
          } catch (e) {
            if (strict) throw e;
            clientLog.warn("client.storage_failed", { store: "outbox", op: "migrate" }, { err: e });
          }
        }
        if (!sameEmail(identityRef.current?.email ?? null, email ?? null)) return outboxRef.current;
        outboxRef.current = queued;
        setOutboxState(queued);
        return queued;
      }),
    [onOutboxChain, identityRef],
  );

  /** Drop staged direct writes the server already shows (their answer was lost): nothing left to confirm. */
  const pruneSettled = useCallback(
    async (rows: readonly Expense[] | undefined, email: string) => {
      // Not this tab's writes in flight, nor another tab's that may still be waiting for its answer.
      const prunable = (o: OutboxOp) => !directInFlight.current.has(o.rev) && !awaitingElsewhere(o) && settledByServer(o, rows);
      const done = new Set(outboxRef.current.filter(prunable).map((o) => o.rev));
      if (!done.size) return;
      await setOutbox((ops) => ops.filter((o) => !done.has(o.rev) || !prunable(o)), email)
        .catch((e) => clientLog.warn("client.storage_failed", { store: "outbox", op: "tidy" }, { err: e }));
    },
    [setOutbox],
  );

  // One request at a time per expense (H2): the outbox flush and direct saves/deletes of the same spend
  // take turns, so an older queued write can't land after a newer confirmed one.
  const expenseLocks = useRef(new Map<string, Promise<unknown>>());
  const withExpense = useCallback(<T,>(id: string, run: () => Promise<T>): Promise<T> => {
    // Across tabs too, where the browser has Web Locks.
    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (locks) return locks.request(`${tripSettings().storagePrefix}:expense:${id}`, () => run()) as Promise<T>;
    const prev = expenseLocks.current.get(id) ?? Promise.resolve();
    const p = prev.then(run, run);
    const tail = p.then(
      () => {},
      () => {},
    );
    expenseLocks.current.set(id, tail);
    void tail.then(() => {
      if (expenseLocks.current.get(id) === tail) expenseLocks.current.delete(id);
    });
    return p;
  }, []);
  const flushing = useRef(false);
  const flushAgain = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
      if (lockRetryTimer.current) clearTimeout(lockRetryTimer.current);
    },
    [],
  );

  /** After a 429: hold the outbox until Retry-After (bounded backoff), then try again. */
  const noteRateLimit = useCallback((e: unknown) => {
    if (!(e instanceof ApiError && e.status === 429)) return;
    const wait = backoffMs(rateLimitStreak.current++, e.retryAfterMs);
    retryAt.current = Date.now() + wait;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => void flushRef.current(), wait);
  }, []);

  /**
   * Send queued spends in order. Stops at the first failure worth retrying (offline, expired sign-in,
   * 429 until Retry-After, server error); keeps ops the server refuses in the failed list.
   */
  const flushOutbox = useCallback(async () => {
    if (flushing.current) {
      flushAgain.current = true;
      return;
    }
    const email = identityRef.current?.email;
    const gen = accountGen.current;
    if (!email || Date.now() < retryAt.current) return;
    flushing.current = true;
    let refused = 0;
    const run = async () => {
      const tried = new Set<string>();
      for (;;) {
        if (gen !== accountGen.current) return;
        const op = outboxRef.current.find((o) => !o.failed && !tried.has(o.rev));
        if (!op) break;
        tried.add(op.rev);
        const outcome = await withExpense(op.id, async (): Promise<"ok" | "stop"> => {
          // Superseded meanwhile (a newer edit replaced it, or a direct save confirmed something newer)?
          if (gen !== accountGen.current) return "stop";
          // Re-read the stored queue: another tab may have sent, replaced or retired it.
          let current: OutboxOp[];
          try {
            current = await loadQueued(email, true);
          } catch (e) {
            clientLog.warn("client.storage_failed", { store: "outbox", op: "read" }, { err: e });
            // Not sent and not sendable until storage is readable again: list them as failed (retry
            // re-reads storage) instead of leaving them looking pending.
            if (gen === accountGen.current && sameEmail(identityRef.current?.email, email)) {
              outboxRef.current = unreadable(outboxRef.current);
              setOutboxState(outboxRef.current);
              refused++;
            }
            return "stop";
          }
          if (gen !== accountGen.current) return "stop";
          if (!current.some((o) => o.rev === op.rev && !o.failed)) return "ok";
          if (supersededRevs.current.has(op.rev)) {
            await setOutbox((ops) => ops.filter((o) => o.rev !== op.rev), email).catch(() => {});
            return "ok";
          }
          // The version this write landed at. Left unset on a replay of a row someone has since changed: the next edit then conflicts, as it should.
          let landed: number | undefined;
          try {
            if (op.op === "put") {
              const row = await api<Expense>("PUT", `/api/expenses/${op.id}`, op.body, expenseHeaders(op));
              confirm((s) => withExpenseRow(s, row), gen);
              if (Object.entries(asRow(op.body)).every(([k, v]) => v === undefined || JSON.stringify(row[k as keyof Expense]) === JSON.stringify(v))) landed = row.version;
            } else {
              const result = await api<{ ok: true; replayed?: boolean; row?: Expense | null }>("DELETE", `/api/expenses/${op.id}`, undefined, expenseHeaders(op)).catch((e) => {
                // Already gone is what a delete wanted (404, or someone else deleted it first).
                if (!(e instanceof ApiError && (e.status === 404 || expenseConflict(e) === "deleted"))) throw e;
                return { ok: true as const, replayed: false, row: null };
              });
              confirm((s) => result.replayed && result.row ? withExpenseRow(s, result.row) : withoutExpense(s, op.id), gen);
            }
          } catch (e) {
            if (gen !== accountGen.current) return "stop";
            if (retryable(e)) {
              if (sessionExpired(e)) setConnection("signed-out");
              noteRateLimit(e);
              // It may have landed: a later edit must queue behind it, not replace it (see saveExpense).
              if (noAnswer(e)) await setOutbox((ops) => ops.map((o) => (o.rev === op.rev ? { ...o, uncertain: true } : o)), email).catch(() => {});
              return "stop";
            }
            clientLog.warn("client.spend_refused", { status: e instanceof ApiError ? e.status : undefined, conflict: !!expenseConflict(e) }, { err: e, ref: e instanceof ApiError ? e.requestId : undefined });
            const failed: FailedInfo = { at: now(), status: e instanceof ApiError ? e.status : -1, error: e instanceof Error ? e.message : String(e), conflict: expenseConflict(e) };
            try {
              await setOutbox((ops) => ops.map((o) => (o.rev === op.rev ? { ...o, failed } : o)), email);
              refused++;
              // Show what the other device did straight away, rather than at the next poll.
              if (failed.conflict) {
                const latest = await api<PeopleState>("GET", "/api/state").catch(() => null);
                if (latest) confirm((s) => ({ ...s, expenses: latest.expenses ?? s.expenses }), gen);
              }
            } catch (storageError) {
              clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError });
              return "stop";
            }
            return "ok";
          }
          rateLimitStreak.current = 0;
          try {
            // Exactly this revision: a newer edit of the same spend queued meanwhile stays queued.
            // A later edit queued behind this one was based on it, so it starts from what this write made.
            await setOutbox((ops) => ops.filter((o) => o.rev !== op.rev).map((o) => (o.id === op.id && landed !== undefined && !o.failed ? { ...o, base: landed } : o)), email);
          } catch (storageError) {
            // Retaining a completed idempotent operation is safer than claiming
            // it was removed when storage rejected the write.
            clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError });
            return "stop";
          }
          return "ok";
        });
        if (outcome === "stop") return;
      }
    };
    try {
      // One tab flushes at a time (Web Locks where available; otherwise each tab on its own, as before).
      const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
      if (locks) {
        const got = await locks.request(`${tripSettings().storagePrefix}:outbox-flush:${email.toLowerCase()}`, { ifAvailable: true }, async (lock) => {
          if (!lock) return false;
          await run();
          return true;
        });
        // Another tab is flushing. It may have read the queue before this tab's latest save, so look again shortly.
        if (!got && gen === accountGen.current) {
          if (lockRetryTimer.current) clearTimeout(lockRetryTimer.current);
          lockRetryTimer.current = setTimeout(() => void flushRef.current(), FLUSH_LOCK_RETRY_MS);
        }
      } else await run();
    } finally {
      flushing.current = false;
      if (refused) toast.error(t.people.offlineSyncFailed);
      if (flushAgain.current) {
        flushAgain.current = false;
        if (gen === accountGen.current) void flushRef.current();
      }
    }
  }, [confirm, setOutbox, withExpense, loadQueued, noteRateLimit, identityRef, accountGen, setConnection]);
  flushRef.current = flushOutbox;
  useLayoutEffect(() => {
    resets.current.outbox = () => {
      directInFlight.current.clear();
      supersededRevs.current.clear();
      queueReadable.current = false;
      retryAt.current = 0;
      rateLimitStreak.current = 0;
    };
  }, [resets]);

  return { outbox, outboxRef, setOutboxState, queueReadable, directInFlight, beginDirect, endDirect, supersededRevs, onOutboxChain, setOutbox, loadQueued, pruneSettled, withExpense, noteRateLimit, flushOutbox, flushRef };
}

/** Queued ops marked as unreadable (failed with STORAGE_UNAVAILABLE), unless already failed. */
const unreadable = (ops: OutboxOp[]): OutboxOp[] =>
  ops.map((o) => (o.failed ? o : { ...o, failed: { at: now(), status: STORAGE_UNAVAILABLE, error: "This phone's storage couldn't be read" } }));

/** Load /api/me then /api/state for the same account; on focus, reconnect and every 30–60 s. */
export function useRefresh({
  identityRef,
  accountGen,
  resets,
  setAccount,
  confirmAccount,
  connection,
  setConnection,
  setSyncedAt,
  baseRef,
  settled,
  settleSeq,
  setBase,
  outboxRef,
  setOutboxState,
  onOutboxChain,
  loadQueued,
  pruneSettled,
  flushOutbox,
}: AccountRefs & {
  setAccount: (next: Me | null) => void;
  /** /api/me confirmed this account (or the device proved offline or expired for the remembered one): the private plan may load. */
  confirmAccount: (email: string | null) => void;
  connection: Connection;
  setConnection: (c: Connection) => void;
  setSyncedAt: (at: string | null) => void;
  baseRef: RefObject<PeopleState | null>;
  settled: RefObject<{ seq: number; fn: Patch }[]>;
  settleSeq: RefObject<number>;
  setBase: (next: PeopleState | null, persist?: boolean) => void;
  outboxRef: RefObject<OutboxOp[]>;
  setOutboxState: (ops: OutboxOp[]) => void;
  onOutboxChain: <T>(run: () => Promise<T>) => Promise<T>;
  loadQueued: (email: string | null | undefined, strict?: boolean) => Promise<OutboxOp[]>;
  pruneSettled: (rows: readonly Expense[] | undefined, email: string) => Promise<void>;
  flushOutbox: () => Promise<void>;
}) {
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  /** Rate-limited refreshes wait until then (the live state stays). */
  const refreshNotBefore = useRef(0);
  const mismatchRetries = useRef(0);
  const refreshGeneration = useRef(0);

  /** Forget this account on this device (the server says it isn't on the trip). */
  const forgetAccount = useCallback(
    (email: string | undefined) => {
      clearPrivateSession(email, onOutboxChain);
      setAccount(null);
      confirmAccount(null);
      setBase(null, false);
      outboxRef.current = [];
      setOutboxState([]);
      setSyncedAt(null);
      setConnection("signed-out");
    },
    [setAccount, confirmAccount, setBase, outboxRef, setOutboxState, setSyncedAt, setConnection, onOutboxChain],
  );

  /** 429 on a refresh: wait as asked (bounded) and keep what's shown. True when there's live state to keep. */
  const rateLimitedRefresh = useCallback((e: unknown) => {
    if (!(e instanceof ApiError && e.status === 429)) return false;
    refreshNotBefore.current = Date.now() + backoffMs(0, e.retryAfterMs);
    return !!baseRef.current;
  }, [baseRef]);

  const refresh = useCallback(async () => {
    if (Date.now() < refreshNotBefore.current) return;
    const generation = ++refreshGeneration.current;
    let account: Me;
    try {
      account = await api<Me>("GET", "/api/me");
    } catch (e) {
      if (generation !== refreshGeneration.current) return;
      // Only the worker's explicit "not on the trip" forgets this device's copy. Any other 403 (a WAF block
      // or challenge page on a foreign IP or VPN) is treated like a lost connection: nothing is wiped.
      if (notOnTrip(e)) {
        forgetAccount(identityRef.current?.email);
        return;
      }
      if (rateLimitedRefresh(e)) return;
      const expired = sessionExpired(e);
      const known = identityRef.current ?? readIdentity()?.me ?? null;
      setAccount(known);
      // Offline or expired: the remembered account's own last copies may be shown.
      confirmAccount(known?.email ?? null);
      const isTraveler = known && (known.role ?? "traveler") === "traveler";
      const cached = isTraveler ? readCache(known.email) : null;
      setBase(cached?.state ?? null, false);
      setSyncedAt(cached?.at ?? null);
      // Expired: keep the cached plan, tickets and queued spends (same person, read-only until they sign in again).
      setConnection(expired ? "signed-out" : "offline");
      await loadQueued(isTraveler ? known.email : null);
      return;
    }

    if (generation !== refreshGeneration.current) return;
    const previousEmail = identityRef.current?.email;
    const previousRole = identityRef.current ? (identityRef.current.role ?? "traveler") : undefined;
    const switched = !!previousEmail && (!sameEmail(previousEmail, account.email) || previousRole !== (account.role ?? "traveler"));
    // Another account: its confirmation waits until the previous one's private copies are gone from memory and the caches.
    const cleared = previousEmail && !sameEmail(previousEmail, account.email) ? clearPrivateOfflineData() : null;
    setAccount(account);
    if (cleared) void cleared.finally(() => generation === refreshGeneration.current && confirmAccount(account.email));
    else confirmAccount(account.email);
    if (switched) {
      // /api/me is authoritative. Hide the previous traveler's plan and suspend writes while /api/state loads.
      setBase(null, false);
      outboxRef.current = [];
      setOutboxState([]);
      setSyncedAt(null);
      setConnection("loading");
    }
    try {
      writeIdentity(account);
    } catch {
      // The authenticated session still works without a remembered identity.
    }
    notifyContentAudience();

    if ((account.role ?? "traveler") !== "traveler") {
      // A family member never keeps the travelers' private copies (plan, tickets, cached prices, queued spends) on this device.
      if ((previousRole ?? "traveler") === "traveler") {
        void clearPrivateOfflineData({ keepFamilyPlan: true });
        for (const email of new Set([previousEmail, account.email].filter((x): x is string => !!x).map((x) => x.toLowerCase()))) {
          try {
            localStorage.removeItem(cacheKey(email));
          } catch {
            // nothing cached
          }
          // After any outbox write already queued, so none of them can put it back.
          void onOutboxChain(() => Promise.all([deleteOutbox(email), deleteOutbox(email, "writes")]));
          // Only this account's own posts. A traveler who used this phone before keeps theirs (the owner filter hides them).
          if (sameEmail(email, account.email)) void forgetJournal(email).catch(() => {});
        }
      }
      setBase(null, false);
      outboxRef.current = [];
      setOutboxState([]);
      setSyncedAt(now());
      setConnection("online");
      return;
    }

    const gen = accountGen.current;
    // Changes confirmed after this point may be missing from what /api/state returns: re-applied below.
    const readFrom = settleSeq.current;
    try {
      const s = await api<PeopleState>("GET", "/api/state");
      if (generation !== refreshGeneration.current || gen !== accountGen.current) return;
      if (!sameEmail(s.me.email, account.email)) {
        // The sign-in changed between the two calls: drop this answer (touching nothing) and ask again.
        if (mismatchRetries.current++ < 2) void Promise.resolve().then(() => refreshRef.current());
        return;
      }
      mismatchRetries.current = 0;
      let next = s;
      for (const c of settled.current) if (c.seq > readFrom) next = c.fn(next);
      settled.current = settled.current.filter((c) => c.seq > readFrom);
      setBase(next);
      setSyncedAt(now());
      setConnection("online");
      if (next.plan_published_at) notePlanPublished(next.plan_published_at);
      await loadQueued(account.email);
      if (generation !== refreshGeneration.current || gen !== accountGen.current) return;
      await pruneSettled(next.expenses, account.email);
      if (generation !== refreshGeneration.current || gen !== accountGen.current) return;
      if (outboxRef.current.some((o) => !o.failed)) void flushOutbox();
    } catch (e) {
      if (generation !== refreshGeneration.current || gen !== accountGen.current) return;
      if (notOnTrip(e)) {
        forgetAccount(account.email);
        return;
      }
      if (rateLimitedRefresh(e)) return;
      const cached = readCache(account.email);
      setBase(cached?.state ?? null, false);
      setSyncedAt(cached?.at ?? null);
      setConnection(sessionExpired(e) ? "signed-out" : "offline");
      await loadQueued(account.email);
    }
  }, [setBase, setAccount, confirmAccount, forgetAccount, flushOutbox, loadQueued, pruneSettled, rateLimitedRefresh, onOutboxChain, identityRef, accountGen, settled, settleSeq, outboxRef, setOutboxState, setSyncedAt, setConnection]);
  refreshRef.current = refresh;

  // Initial load + refresh on focus / reconnect / interval.
  useEffect(() => {
    refresh();
    const onVisible = () => document.visibilityState === "visible" && refresh();
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);
  useEffect(() => {
    const ms = connection === "online" ? 60_000 : 30_000;
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), ms);
    return () => clearInterval(t);
  }, [connection, refresh]);
  useLayoutEffect(() => {
    resets.current.refresh = () => {
      refreshNotBefore.current = 0;
    };
  }, [resets]);

  return { refresh, refreshRef };
}
