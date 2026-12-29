/**
 * The people layer's domain actions: votes, comments, ideas, approvals, bookings, quotes, checklist ticks,
 * spends (with the offline outbox), tickets and the account's own settings. Each change is optimistic
 * (`useMutate`): shown at once, confirmed or reverted for the account that started it.
 */
import { forgetDevicePush } from "./notify";
import { useCallback, useRef, type RefObject } from "react";
import { isActiveReport } from "@/lib/booked";
import type { Attachment, ItemOwner, BacklogItem, BookingRefund, BookingReport, Comment, Expense, Me, NewExpense, PeopleState, PrepCustom, PrepOverride, PriceQuote, SpendDismissal, StopOutcome } from "@/shared/api";
import { PREVIEW_READ_ONLY_ERROR, REFUND_OVER_LIMIT_ERROR } from "@/shared/api";
import type { StopOrder } from "@/shared/stop-order";
import type { StopEdit } from "@/shared/stop-edits";
import { isMe } from "./identity";
import { optimisticRow } from "./spend-wire";
import { rosterFromPeople, setKnownPeople, setRoster } from "./roster";
import { t } from "@/i18n";
import { clearPrivateOfflineData, removeOfflineFile } from "./offline";
import type { PeopleApi, VoteValue } from "./people";
import { ApiError, api, friendlyError, retryable, sessionExpired } from "./people-api";
import { clearPrivateSession, now, sameEmail } from "./people-session";
import { applyOutbox, awaitingElsewhere, type Connection, expenseConflict, expenseHeaders, type FailedExpense, newExpenseId, newRev, noAnswer, type OutboxOp, type Patch, settledByServer, TAB_ID, withExpenseRow, withoutExpense } from "./people-sync";
import { addBacklogWrite, addCommentWrite, addPrepTaskWrite, approveWrite, deleteBacklogWrite, deleteCommentWrite, itemOwnerWrite, placeRow, prepAudienceWrite, prepOverrideWrite,removePrepTaskWrite, spendDismissalWrite, stopOrderWrite, stopOutcomeWrite, tickWrite, tmpId, updateBacklogWrite, voteWrite } from "./people-writes";
import "./stop-edit-writes"; // registers the stop edit kinds (C1)
import "./availability-writes"; // registers the unavailable-hours kinds (issue 73)
import "./photo-request-writes"; // registers the photo-request kinds
import "./plan-writes"; // registers the plan edit kind (roadmap 3.3): a change waiting on the phone must be known after a reload
import { toast } from "./toast";
import { readable, type QueuedWrite, type WriteKind, type WriteOptions, type WriteResult } from "./write-queue";
import { track } from "./track";
import { clientLog } from "@/lib/log";


export const fileUrl = (id: string) => `/api/attachments/${encodeURIComponent(id)}`;

const NO_OVERRIDES: PrepOverride[] = [];
const NO_CUSTOM: PrepCustom[] = [];
const NO_DISMISSALS: SpendDismissal[] = [];
const NO_OWNERS: ItemOwner[] = [];
const ownersById = (list: ItemOwner[]): ReadonlyMap<string, ItemOwner> => new Map(list.map((o) => [o.item_id, o]));
const NO_OUTCOMES: StopOutcome[] = [];
/** One map per outcomes list, so pages can memo on it. */
const outcomeMaps = new WeakMap<StopOutcome[], Map<string, StopOutcome>>();
const outcomesByKey = (list: StopOutcome[]) => {
  let m = outcomeMaps.get(list);
  if (!m) outcomeMaps.set(list, (m = new Map(list.map((o) => [o.stop_key, o]))));
  return m;
};
const NO_ORDERS: StopOrder[] = [];
const NO_EDITS: StopEdit[] = [];
const orderMaps = new WeakMap<StopOrder[], Map<string, StopOrder>>();
const ordersByDate = (list: StopOrder[]) => {
  let m = orderMaps.get(list);
  if (!m) orderMaps.set(list, (m = new Map(list.map((o) => [o.date, o]))));
  return m;
};
/** Idempotency key for a booking report: the worker returns the first booking when it sees the same key again. */
export const newClientKey = () => `ck-${crypto.randomUUID()}`;


/**
 * Optimistic mutation: shown at once (as a pending overlay), call the API, confirm; on failure only this
 * change is reverted and a toast says why. Mutations run one at a time, each for the account that started it.
 */
export function useMutate({
  accountGen,
  identityRef,
  baseRef,
  pending,
  addPending,
  dropPending,
  confirm,
  setConnection,
  refreshRef,
}: {
  accountGen: RefObject<number>;
  identityRef: RefObject<Me | null>;
  baseRef: RefObject<PeopleState | null>;
  pending: RefObject<Map<number, Patch>>;
  addPending: (fn: Patch) => number;
  dropPending: (k: number) => void;
  confirm: (fn: Patch, gen: number) => void;
  setConnection: (c: Connection) => void;
  refreshRef: RefObject<() => Promise<void>>;
}) {
  const mutationTail = useRef<Promise<void>>(Promise.resolve());
  const mutate = useCallback(
    <R,>(apply: Patch, request: () => Promise<R>, settle?: (s: PeopleState, r: R) => PeopleState, shownInline?: (e: unknown) => boolean): Promise<R> => {
      const gen = accountGen.current;
      const run = mutationTail.current.then(async () => {
        if (gen !== accountGen.current) throw new Error("The account changed");
        if (!identityRef.current || (identityRef.current.role ?? "traveler") !== "traveler") throw new Error("Read-only");
        if (!baseRef.current) {
          // A server-only change (a booking, a price, a refund) before anything has synced: say why nothing happened.
          toast.error(friendlyError(new ApiError("Not connected", 0)));
          throw new Error("Read-only: not connected");
        }
        const k = addPending(apply);
        try {
          const r = await request();
          pending.current.delete(k);
          if (gen !== accountGen.current) return r;
          confirm(settle ? (s) => settle(s, r) : apply, gen);
          return r;
        } catch (e) {
          if (gen !== accountGen.current) throw e;
          dropPending(k);
          if (e instanceof ApiError && e.fromWorker && e.status >= 400 && e.status < 500) clientLog.warn("client.write_refused", { kind: "people.action", status: e.status }, { err: e, ref: e.requestId });
          if (!shownInline?.(e)) toast.error(friendlyError(e));
          if (e instanceof ApiError && e.status === 0) setConnection("offline");
          // Expired sign-in: same person, so their cache and queued spends stay (H3).
          if (sessionExpired(e)) setConnection("signed-out");
          if (e instanceof ApiError && e.status === 404) void refreshRef.current();
          throw e;
        }
      });
      mutationTail.current = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    [addPending, dropPending, confirm, accountGen, identityRef, baseRef, pending, setConnection, refreshRef],
  );
  return mutate;
}

export interface PeopleDeps {
  state: PeopleState | null;
  identity: Me | null;
  me: Me | null;
  connection: Connection;
  readOnly: boolean;
  syncedAt: string | null;
  refresh: () => Promise<void>;
  mutate: <R>(apply: Patch, request: () => Promise<R>, settle?: (s: PeopleState, r: R) => PeopleState, shownInline?: (e: unknown) => boolean) => Promise<R>;
  onOutboxChain: <T>(run: () => Promise<T>) => Promise<T>;
  outbox: OutboxOp[];
  setOutbox: (f: (ops: OutboxOp[]) => OutboxOp[], forEmail?: string) => Promise<void>;
  addPending: (fn: Patch) => number;
  dropPending: (k: number) => void;
  confirm: (fn: Patch, gen: number) => void;
  withExpense: <T>(id: string, run: () => Promise<T>) => Promise<T>;
  directInFlight: RefObject<Set<string>>;
  beginDirect: (rev: string) => void;
  endDirect: (rev: string) => void;
  noteRateLimit: (e: unknown) => void;
  identityRef: RefObject<Me | null>;
  setIdentity: (me: Me | null) => void;
  accountGen: RefObject<number>;
  baseRef: RefObject<PeopleState | null>;
  pending: RefObject<Map<number, Patch>>;
  outboxRef: RefObject<OutboxOp[]>;
  queueReadable: RefObject<boolean>;
  supersededRevs: RefObject<Set<string>>;
  flushRef: RefObject<() => Promise<void>>;
  setConnection: (c: Connection) => void;
  /** The write queue (write-queue.ts). */
  write: <A, R>(kind: WriteKind<A, R>, args: A, opts?: WriteOptions) => Promise<WriteResult<R>>;
  writes: QueuedWrite[];
  retryParked: () => Promise<void>;
  discardParked: () => Promise<void>;
  discardNeedsUpdate: () => Promise<void>;
  canWrite: boolean;
}

/** The refund form says this one beside the amount, so no toast as well. */
export const isRefundOverLimit = (e: unknown) => e instanceof ApiError && e.status === 400 && e.message === REFUND_OVER_LIMIT_ERROR;

/** The value of usePeople(): lookups over the shown state and every action, for the current account. */
export function buildPeopleApi({
  state,
  identity,
  me,
  connection,
  readOnly,
  syncedAt,
  refresh,
  mutate,
  outbox,
  setOutbox,
  addPending,
  dropPending,
  confirm,
  withExpense,
  directInFlight,
  beginDirect,
  endDirect,
  noteRateLimit,
  identityRef,
  setIdentity,
  accountGen,
  baseRef,
  pending,
  outboxRef,
  queueReadable,
  supersededRevs,
  flushRef,
  setConnection,
  onOutboxChain,
  write,
  writes,
  retryParked,
  discardParked,
  discardNeedsUpdate,
  canWrite,
}: PeopleDeps): Omit<PeopleApi, "accountConfirmed"> {
  const s = state;
  const myName = s?.me?.name;
  const expenseName = s?.me?.name ?? null;
  const myId = s?.me?.id ?? identity?.id ?? null;
  const who = { id: myId, name: myName ?? identity?.name ?? null };
  // Who is on the trip: the server's roster (the state's people, else the names /api/me sent and the phone cached). Nothing loaded keeps what was there.
  const travelerNames = identity?.travelers?.length ? identity.travelers : s?.me?.travelers?.length ? s.me.travelers : [];
  const people = rosterFromPeople(s?.people, travelerNames);
  if (people.length) setRoster(people);
  setKnownPeople(s?.people);
  const writableExpenseAccount = (email: string | undefined, gen: number) =>
    !!email && gen === accountGen.current && (identityRef.current?.role ?? "traveler") === "traveler" &&
    sameEmail(identityRef.current?.email, email) && sameEmail(baseRef.current?.me.email, email) &&
    sameEmail(s?.me.email, email);
  /**
   * The version an edit of this spend starts from: its queued op's (a chain of offline edits keeps the first
   * one's base), or the server row's. A brand-new spend is 0; a cached row too old to have a version says nothing.
   */
  const baseOf = (id: string): number | undefined => {
    const queued = outboxRef.current.filter((o) => o.id === id && !o.failed?.conflict).at(-1);
    if (queued && "base" in queued) return queued.base;
    const row = baseRef.current?.expenses?.find((x) => x.id === id);
    return row ? row.version : 0;
  };
  /** A queued write of this spend whose answer never came: a newer write waits behind it instead of replacing it. */
  const mayHaveLanded = (id: string) => outboxRef.current.some((o) => o.id === id && o.uncertain && !o.failed);
  /** The queue without this spend's replaceable ops. */
  const withoutReplaceable = (ops: OutboxOp[], id: string) => ops.filter((o) => o.id !== id || (o.uncertain && !o.failed));
  const saveExpense = async (e: NewExpense, existingId?: string): Promise<{ row: Expense; queued: boolean }> => {
    track(existingId ? "spend.edit" : "spend.add");
    if (!expenseName) throw new Error("Not signed in");
    const email = identityRef.current?.email;
    const gen = accountGen.current;
    if (!writableExpenseAccount(email, gen)) throw new Error("Read-only: not connected");
    const id = existingId ?? newExpenseId();
    const queuedRow = outboxRef.current.find((o): o is Extract<OutboxOp, { op: "put" }> => o.op === "put" && o.id === id)?.row;
    const prevRow = baseRef.current?.expenses?.find((x) => x.id === id) ?? queuedRow;
    const row: Expense = { ...optimisticRow(e), id, city: e.city ?? null, created_by: prevRow?.created_by ?? expenseName, created_at: prevRow?.created_at ?? now() };
    const queue = async () => {
      try {
        // Replaces any older queued op for this spend (sent or refused): a fresh revision.
        await setOutbox((ops) => [...withoutReplaceable(ops, id), { op: "put", id, rev: newRev(), base: baseOf(id), body: e, row }], email);
      } catch (storageError) {
        clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError });
        toast.error(t.people.saveOfflineFailed);
        throw storageError;
      }
      toast.success(t.people.savedOffline);
      return { row, queued: true };
    };
    const k = connection === "online" ? addPending((st) => withExpenseRow(st, row)) : null;
    // The base is read once this spend's earlier write has finished, so it's what that write made.
    return withExpense(id, async () => {
      if (!writableExpenseAccount(email, gen)) {
        if (k !== null) dropPending(k);
        throw new Error("The account changed");
      }
      if (k === null) return queue();
      if (mayHaveLanded(id)) {
        dropPending(k);
        const out = await queue();
        void flushRef.current();
        return out;
      }
      const base = baseOf(id);
      const out = await directWrite({
        id, email, gen, k,
        op: { op: "put", id, rev: newRev(), base, body: e, row },
        awaiting: "Direct save awaiting confirmation",
        send: (rev) => api<Expense>("PUT", `/api/expenses/${id}`, e, expenseHeaders({ rev, base })),
        sent: (saved) => (st) => withExpenseRow(st, saved),
        savedOffline: t.people.savedOffline,
        storageFailed: t.people.saveOfflineFailed,
      });
      return out.queued ? { row, queued: true } : { row: out.result, queued: false };
    });
  };

  /**
   * Send one spend write directly, with the outbox as its safety net (H2, H3, M4):
   *  - stage it durably first (replacing older queued ops of the spend, kept inside it until it's answered),
   *    inert until a retryable failure says it must be replayed;
   *  - if storage refuses (iOS Safari can lose IndexedDB after the app was in the background), send it
   *    anyway, but only when this tab last read the queue successfully and it held nothing for this spend
   *    (the worker's receipt keeps the revision exactly-once); otherwise refuse, as no older op may replay over it;
   *  - retryable failure: queue it (again, if another tab discarded the staged copy) unless a newer edit
   *    of the spend was queued meanwhile;
   *  - refused: it and the older ops it replaced go to the failed list.
   */
  async function directWrite<R>({ id, email, gen, k, op, awaiting, send, sent, savedOffline, storageFailed }: {
    id: string;
    email: string | undefined;
    gen: number;
    k: number;
    op: OutboxOp;
    awaiting: string;
    send: (rev: string) => Promise<R>;
    sent: (r: R) => Patch;
    savedOffline: string;
    storageFailed: string;
  }): Promise<{ queued: true } | { queued: false; result: R }> {
    const { rev } = op;
    beginDirect(rev);
    try {
      let older: OutboxOp[] = [];
      try {
        await setOutbox((ops) => {
          // Not this write itself: a retry after a lost commit already sees it stored.
          older = ops.filter((o) => o.id === id && o.rev !== rev);
          const stagedOp: OutboxOp = { ...op, failed: { at: now(), status: -1, error: awaiting, awaiting: true, tab: TAB_ID } };
          return [...ops.filter((o) => o.id !== id), older.length ? { ...stagedOp, replaces: older } : stagedOp];
        }, email);
      } catch (storageError) {
        // Send without a durable copy only when this tab's last read of the queue succeeded and showed
        // nothing queued for this spend: otherwise an older op could replay over this write later. `older` is the
        // fresh read when the read worked but the write failed (storage full): it can hold another tab's newer op.
        if (!queueReadable.current || older.length > 0 || outboxRef.current.some((o) => o.id === id && o.rev !== rev)) {
          dropPending(k);
          toast.error(storageFailed);
          throw storageError;
        }
        clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError });
      }
      if (!writableExpenseAccount(email, gen)) {
        dropPending(k);
        throw new Error("The account changed");
      }
      const olderRevs = new Set(older.map((o) => o.rev));
      try {
        const result = await send(rev);
        pending.current.delete(k);
        if (gen !== accountGen.current) return { queued: false, result };
        // This tab never replays the confirmed write or the older ones it replaced, even if cleanup fails.
        supersededRevs.current.add(rev);
        for (const r of olderRevs) supersededRevs.current.add(r);
        confirm(sent(result), gen);
        await setOutbox((ops) => ops.filter((o) => o.rev !== rev && !olderRevs.has(o.rev)), email).catch((err) => clientLog.warn("client.storage_failed", { store: "outbox", op: "tidy" }, { err }));
        return { queued: false, result };
      } catch (err) {
        if (gen !== accountGen.current) {
          pending.current.delete(k);
          throw err;
        }
        dropPending(k);
        // Offline, expired sign-in, rate-limited, server trouble or a WAF page: keep it on the phone and send it later (H3, M4).
        // A read-only preview isn't queued: it would never be accepted there.
        if (retryable(err) && !(err instanceof ApiError && err.code === "preview_read_only")) {
          noteRateLimit(err);
          if (sessionExpired(err)) setConnection("signed-out");
          else if (err instanceof ApiError && err.status === 0) setConnection("offline");
          const { replaces: _r, failed: _f, ...rest } = op;
          // No answer: it may have landed, so a later edit queues behind it rather than replacing it.
          const queued: OutboxOp = noAnswer(err) ? { ...rest, uncertain: true } : rest;
          try {
            await setOutbox((ops) => {
              if (ops.some((o) => o.rev === rev)) return ops.map((o) => (o.rev === rev ? queued : o));
              // Not stored: staging failed, or another tab discarded the staged copy. Queue it again,
              // unless a newer edit of this spend was queued meanwhile (that one wins).
              if (ops.some((o) => o.id === id && !olderRevs.has(o.rev))) return ops;
              return [...ops.filter((o) => o.id !== id), queued];
            }, email);
          } catch (storageError) {
            toast.error(storageFailed);
            throw storageError;
          }
          toast.success(savedOffline);
          return { queued: true };
        }
        // Refused for good: it and the older queued ops it replaced stay on the phone as failed (retry, edit or discard).
        const failed = { at: now(), status: err instanceof ApiError ? err.status : -1, error: err instanceof Error ? err.message : String(err), conflict: expenseConflict(err) };
        const replacedInfo = { at: failed.at, status: -1, error: "Replaced by a write the server refused" };
        await setOutbox((ops) => {
          const restored = (ops.find((o) => o.rev === rev)?.replaces ?? []).map((o) => (o.failed ? o : { ...o, failed: replacedInfo }));
          const rest = ops.filter((o) => o.rev !== rev).map((o) => (olderRevs.has(o.rev) && !o.failed ? { ...o, failed: replacedInfo } : o));
          const { replaces: _r, ...mine } = op;
          return [...rest, ...restored, { ...mine, failed }];
        }, email).catch((storageError) => clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError }));
        if (failed.conflict) void refresh(); // show what the other device did, instead of this edit
        toast.error(failed.conflict === "deleted" ? t.money.spend.conflictDeleted : failed.conflict ? t.money.spend.conflictChanged : friendlyError(err));
        throw err;
      }
    } finally {
      endDirect(rev);
    }
  }

  const deleteExpense = async (id: string) => {
    const email = identityRef.current?.email;
    const gen = accountGen.current;
    if (!writableExpenseAccount(email, gen)) throw new Error("Read-only: not connected");
    const queue = async () => {
      await setOutbox((ops) => [...withoutReplaceable(ops, id), { op: "delete", id, rev: newRev(), base: baseOf(id) }], email);
      toast.success(t.people.deletedOffline);
    };
    // Wait for any in-flight send before staging the deletion for this spend.
    return withExpense(id, async () => {
      if (!writableExpenseAccount(email, gen)) throw new Error("The account changed");
      const k = addPending((st) => withoutExpense(st, id));
      if (connection !== "online" || mayHaveLanded(id)) {
        try {
          await queue();
          if (connection === "online") void flushRef.current();
        } catch (storageError) {
          clientLog.warn("client.storage_failed", { store: "outbox", op: "write" }, { err: storageError });
          toast.error(t.people.deleteOfflineFailed);
          throw storageError;
        } finally {
          dropPending(k);
        }
        return;
      }
      const base = baseOf(id);
      await directWrite({
        id, email, gen, k,
        op: { op: "delete", id, rev: newRev(), base },
        awaiting: "Direct deletion awaiting confirmation",
        send: (rev) =>
          api<{ ok: true; replayed?: boolean; row?: Expense | null }>("DELETE", `/api/expenses/${id}`, undefined, expenseHeaders({ rev, base })).catch((err) => {
            // Already gone is what a delete wanted (404, or someone else deleted it first).
            if (!(err instanceof ApiError && (err.status === 404 || expenseConflict(err) === "deleted"))) throw err;
            return { ok: true as const, replayed: false, row: null };
          }),
        sent: (result) => (st) => (result.replayed && result.row ? withExpenseRow(st, result.row) : withoutExpense(st, id)),
        savedOffline: t.people.deletedOffline,
        storageFailed: t.people.deleteOfflineFailed,
      });
    });
  };
  // Not listed: this tab's direct writes still in flight, another tab's for a grace period (its answer may
  // still come), and staged writes the server already shows.
  const nowMs = Date.now();
  const failedExpenses: FailedExpense[] = outbox.flatMap((o) =>
    o.failed && !directInFlight.current.has(o.rev) && !awaitingElsewhere(o, nowMs) && !settledByServer(o, baseRef.current?.expenses)
      ? [{ rev: o.rev, id: o.id, op: o.op, row: o.op === "put" ? o.row : undefined, ...o.failed }]
      : [],
  );
  // Queued ops this tab already knows are superseded (a newer direct write landed) aren't shown as pending.
  const liveOutbox = outbox.filter((o) => o.failed || !supersededRevs.current.has(o.rev));
  const quotesFor = (id: string) =>
    (s?.quotes?.filter((q) => q.target_id === id) ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    state: s,
    me,
    travelers: people.map((p) => p.name),
    roster: people,
    myId,
    isMe: (id, name) => isMe(who, id, name),
    personName: (id, fallback = "") => (id ? (s?.people?.[id]?.name ?? fallback) : fallback),
    connection,
    readOnly,
    canWrite,
    online: connection === "online",
    syncedAt,
    refresh,

    votesFor: (id) => s?.votes.filter((v) => v.target_id === id) ?? [],
    myVote: (id) => (s?.votes.find((v) => v.target_id === id && isMe(who, v.user_id, v.user))?.value ?? 0) as VoteValue | 0,
    commentsFor: (id) =>
      (s?.comments.filter((c) => c.target_id === id) ?? []).sort((a, b) => a.created_at.localeCompare(b.created_at)),
    bookingsFor: (id) => s?.bookings.filter((b) => b.target_id === id && isActiveReport(b)) ?? [],
    quotesFor,
    latestQuote: (id) => quotesFor(id)[0],
    approvalsFor: (id) => s?.approvals.filter((a) => a.changeset_id === id) ?? [],
    ticksFor: (id) => s?.checklist.filter((t) => t.item_id === id) ?? [],
    isTicked: (id, user) => s?.checklist.find((t) => t.item_id === id && (user === undefined ? isMe(who, t.user_id, t.user) : t.user === user))?.done,

    addBacklog: async (b, opts) => {
      const temp: BacklogItem = { id: tmpId(), ...b, created_by: myName ?? "", ...(myId ? { created_by_id: myId } : {}), created_at: now(), updated_at: now(), status: "new" };
      const r = await write(addBacklogWrite, { input: b, temp }, opts);
      return r.result ?? temp;
    },
    updateBacklog: async (id, patch, opts) => {
      const r = await write(updateBacklogWrite, { id, patch }, opts);
      return r.result ?? { ...(s?.backlog.find((x) => x.id === id) as BacklogItem), ...patch };
    },
    deleteBacklog: async (id, opts) => {
      await write(deleteBacklogWrite, { id }, opts);
    },
    vote: async (targetId, v, opts) => {
      await write(voteWrite, { target_id: targetId, value: v }, opts);
    },
    addComment: async (targetId, body, opts) => {
      const temp: Comment = { id: tmpId(), target_id: targetId, user: myName ?? "", ...(myId ? { user_id: myId } : {}), body, created_at: now() };
      const r = await write(addCommentWrite, { temp }, opts);
      return r.result ?? temp;
    },
    deleteComment: async (id, opts) => {
      await write(deleteCommentWrite, { id }, opts);
    },
    approve: async (changesetId, decision, note, choice, opts) => {
      const r = await write(approveWrite, { changeset_id: changesetId, decision, note, choice }, opts);
      return r.result ?? { changeset_id: changesetId, user: myName ?? "", ...(myId ? { user_id: myId } : {}), decision, choice: choice ?? null, note, created_at: now() };
    },
    reportBooking: (input) => {
      track("booking.report");
      const b = { ...input, client_key: input.client_key ?? newClientKey() };
      const temp: BookingReport = { id: tmpId(), ...b, user: myName ?? "", ...(myId ? { user_id: myId } : {}), created_at: now() };
      return mutate(
        (st) => ({ ...st, bookings: [...st.bookings, temp] }),
        () => api<BookingReport>("POST", "/api/bookings", b),
        // A retried report comes back as the booking already saved: placeRow keeps one copy.
        (st, row) => ({ ...st, bookings: placeRow(st.bookings, temp.id, row) }),
      );
    },
    editBooking: async (id, b) => {
      const before = s?.bookings.find((x) => x.id === id);
      const row = await mutate(
        (st) => ({ ...st, bookings: st.bookings.map((x) => (x.id === id ? { ...x, ...b } : x)) }),
        () => api<BookingReport>("PATCH", `/api/bookings/${encodeURIComponent(id)}`, b),
        (st, row) => ({ ...st, bookings: st.bookings.map((x) => (x.id === id ? row : x)) }),
      );
      // Who paid moves every report of the same payment (worker/bookings.ts): reload to show the others too.
      if (before && (before.paid_by ?? null) !== (row.paid_by ?? null)) void refresh();
      return row;
    },
    payBooking: async (id, input) => {
      track("booking.paid");
      const b = { ...input, client_key: input.client_key ?? newClientKey() };
      const row = await mutate(
        (st) => st,
        () => api<BookingReport>("POST", `/api/bookings/${encodeURIComponent(id)}/paid`, b),
        // In place (pay later) or a new balance payment beside its deposit.
        (st, row) => ({ ...st, bookings: st.bookings.some((x) => x.id === row.id) ? st.bookings.map((x) => (x.id === row.id ? row : x)) : [...st.bookings, row] }),
      );
      return row;
    },
    // The payment stays: the booking moves to closed_bookings, where it's still counted until a refund comes back.
    cancelBooking: (id, note) =>
      mutate(
        (st) => {
          const row = st.bookings.find((x) => x.id === id);
          return { ...st, bookings: st.bookings.filter((x) => x.id !== id), closed_bookings: row ? [{ ...row, status: "cancelled" as const }, ...(st.closed_bookings ?? [])] : st.closed_bookings };
        },
        () => api<BookingReport>("POST", `/api/bookings/${encodeURIComponent(id)}/cancel`, note ? { note } : {}),
        (st, row) => ({ ...st, bookings: st.bookings.filter((x) => x.id !== id), closed_bookings: row.cost == null ? (st.closed_bookings ?? []).filter((x) => x.id !== id) : placeRow(st.closed_bookings ?? [], null, row, "start") }),
      ),
    addRefund: (bookingId, input) => {
      const body = { ...input, client_key: input.client_key ?? newClientKey() };
      return mutate(
        (st) => st,
        () => api<BookingRefund>("POST", `/api/bookings/${encodeURIComponent(bookingId)}/refunds`, body),
        (st, row) => ({ ...st, refunds: placeRow(st.refunds ?? [], null, row) }),
        isRefundOverLimit,
      );
    },
    setRefundStatus: (bookingId, refundId, status, refundedOn) =>
      mutate(
        (st) => st,
        () => api<BookingRefund>("PATCH", `/api/bookings/${encodeURIComponent(bookingId)}/refunds/${encodeURIComponent(refundId)}`, { status, ...(refundedOn ? { refunded_on: refundedOn } : {}) }),
        (st, row) => ({ ...st, refunds: placeRow(st.refunds ?? [], null, row) }),
      ),
    removeRefund: async (bookingId, refundId) => {
      await mutate(
        (st) => ({ ...st, refunds: (st.refunds ?? []).filter((x) => x.id !== refundId) }),
        () => api("DELETE", `/api/bookings/${encodeURIComponent(bookingId)}/refunds/${encodeURIComponent(refundId)}`),
      );
    },
    addQuote: (q) => {
      const temp: PriceQuote = { id: tmpId(), ...q, user: myName ?? "", ...(myId ? { user_id: myId } : {}), created_at: now(), synced_at: null };
      return mutate(
        (st) => ({ ...st, quotes: [temp, ...(st.quotes ?? [])] }),
        () => api<PriceQuote>("POST", "/api/quotes", q),
        (st, row) => ({ ...st, quotes: placeRow(st.quotes ?? [], temp.id, row, "start") }),
      );
    },
    deleteQuote: async (id) => {
      await mutate(
        (st) => ({ ...st, quotes: (st.quotes ?? []).filter((x) => x.id !== id) }),
        () => api("DELETE", `/api/quotes/${encodeURIComponent(id)}`),
      );
    },
    tick: async (itemId, done, opts) => {
      await write(tickWrite, { item_id: itemId, done }, opts);
    },
    prepOverrides: s?.prep_overrides ?? NO_OVERRIDES,
    prepCustom: s?.prep_custom ?? NO_CUSTOM,
    setPrepOverride: async (taskId, scope, state, opts) => {
      await write(prepOverrideWrite, { task_id: taskId, scope, state }, opts);
    },
    addPrepTask: async (input, opts) => {
      const temp: PrepCustom = { id: tmpId(), ...input, due: input.due ?? null, created_by: myName ?? "", ...(myId ? { created_by_id: myId } : {}), created_at: now(), status: "active" };
      const r = await write(addPrepTaskWrite, { input, temp }, opts);
      return r.result ?? temp;
    },
    setPrepAudience: async (id, audienceIds, opts) => {
      await write(prepAudienceWrite, { id, audience_ids: audienceIds }, opts);
    },
    removePrepTask: async (id, opts) => {
      await write(removePrepTaskWrite, { id }, opts);
    },

    spendDismissals: s?.spend_dismissals ?? NO_DISMISSALS,
    setSpendDismissal: async (itemId, reason, opts) => {
      await write(spendDismissalWrite, { item_id: itemId, reason }, opts);
    },

    stopOutcomes: outcomesByKey(s?.stop_outcomes ?? NO_OUTCOMES),
    setStopOutcome: async (stopKey, outcome, opts) => {
      await write(stopOutcomeWrite, { stop_key: stopKey, outcome }, opts);
    },

    itemOwners: ownersById(s?.item_owners ?? NO_OWNERS),
    setItemOwner: async (itemId, owner, opts) => {
      await write(itemOwnerWrite, { item_id: itemId, owner }, opts);
    },

    stopOrders: ordersByDate(s?.stop_orders ?? NO_ORDERS),
    setStopOrder: async (date, order, opts) => {
      await write(stopOrderWrite, { date, order }, opts);
    },
    stopEdits: s?.stop_edits ?? NO_EDITS,
    write,
    pendingWrites: writes.filter((w) => !w.parked && readable(w)).length,
    needsUpdateWrites: writes.filter((w) => !readable(w)),
    parkedWrites: writes.filter((w) => w.parked && readable(w)),
    retryParkedWrites: retryParked,
    discardParkedWrites: discardParked,
    discardNeedsUpdateWrites: discardNeedsUpdate,

    expenses: applyOutbox(s?.expenses ?? [], liveOutbox),
    pendingExpenseIds: new Set(liveOutbox.filter((o) => !o.failed).map((o) => o.id)),
    failedExpenses,
    retryFailedExpense: async (rev) => {
      // Preserve the revision: the worker's receipt makes an already accepted operation safe to retry.
      await setOutbox((ops) => ops.map((o) => (o.rev === rev ? { ...o, failed: undefined } : o)));
      if (connection === "online") await flushRef.current();
    },
    discardFailedExpense: async (rev) => {
      await setOutbox((ops) => ops.filter((o) => o.rev !== rev));
    },
    resolveConflict: async (rev, choice) => {
      if (choice === "latest") {
        await setOutbox((ops) => ops.filter((o) => o.rev !== rev));
        await refresh();
        return;
      }
      // Re-apply on top of what's there now, as a new revision. A deleted spend comes back under a new id.
      await refresh();
      await setOutbox((ops) => {
        const op = ops.find((o) => o.rev === rev);
        if (!op) return ops;
        const current = baseRef.current?.expenses?.find((x) => x.id === op.id);
        if (op.op === "delete" && !current) return ops.filter((o) => o.rev !== rev);
        const { failed: _f, replaces: _r, ...mine } = op;
        const next: OutboxOp = current
          ? { ...mine, rev: newRev(), base: current.version }
          : { ...(mine as Extract<OutboxOp, { op: "put" }>), rev: newRev(), id: newExpenseId(), base: 0 };
        if (next.op === "put" && !current) next.row = { ...next.row, id: next.id, version: undefined };
        return ops.map((o) => (o.rev === rev ? next : o));
      });
      if (connection === "online") await flushRef.current();
    },
    myName: expenseName,
    saveExpense,
    deleteExpense,
    emails: s?.emails ?? [],
    attachments: s?.attachments ?? [],
    filesFor: (id) => (s?.attachments ?? []).filter((a) => a.target_id === id),
    uploadFile: async (targetId, file, opts) => {
      const gen = accountGen.current;
      // A ticket with no confirmation number yet can make its booking ("Details to come") in the same request.
      const nb = opts?.newBooking;
      const extra = nb ? `&new_booking=1&client_key=${encodeURIComponent(nb.clientKey)}${nb.travelers ? `&travelers=${encodeURIComponent(nb.travelers)}` : ""}` : "";
      const res = await fetch(`/api/attachments?target_id=${encodeURIComponent(targetId)}&filename=${encodeURIComponent(file.name)}${extra}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
      }).catch(() => null);
      const json = res ? ((await res.json().catch(() => ({}))) as Attachment & { error?: string; booking?: BookingReport }) : null;
      if (!res || !res.ok || !json) {
        // A preview's refusal gets its own translated sentence, not the server's English one.
        const refused = json?.error === PREVIEW_READ_ONLY_ERROR;
        toast.error(json?.error && !refused ? t.people.uploadFailed(json.error) : friendlyError(new ApiError(refused ? PREVIEW_READ_ONLY_ERROR : "", res?.status ?? 0)));
        throw new Error(json?.error ?? "upload failed");
      }
      const { booking, ...saved } = json;
      confirm((st) => ({ ...st, attachments: placeRow(st.attachments ?? [], null, saved, "start"), ...(booking ? { bookings: placeRow(st.bookings, null, booking, "start") } : {}) }), gen);
      return saved;
    },
    deleteFile: async (id) => {
      await mutate(
        (st) => ({ ...st, attachments: (st.attachments ?? []).filter((a) => a.id !== id) }),
        () => api("DELETE", fileUrl(id)),
      );
      await removeOfflineFile(fileUrl(id)).catch((e) => clientLog.warn("client.storage_failed", { store: "outbox", op: "tidy" }, { err: e }));
    },
    isTraveler: !!identity && (identity.role ?? "traveler") === "traveler",
    isFamily: identity?.role === "family",
    viewer: identity,
    accountGeneration: accountGen.current,
    signOut: async () => {
      const email = identityRef.current?.email;
      // This phone stops getting their notifications (R3). Bounded, and offline the browser still forgets it.
      const push = forgetDevicePush();
      // No more writes for this account: a send still failing back can't re-queue its spend after the delete.
      identityRef.current = null;
      await clearPrivateSession(email, onOutboxChain);
      await clearPrivateOfflineData().catch(() => {});
      await push;
      // The server ends this session (the one cookie for every trip on the domain), then the sign-in page. Bounded: a server
      // that can't be reached must not trap the person on a screen that says they are signed out.
      await fetch("/api/auth/sign-out", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(2500) }).catch(() => {});
      window.location.assign("/api/sign-in");
    },
    saveLang: async (lang) => {
      track("lang.change", { detail: lang.toLowerCase() });
      const gen = accountGen.current;
      await api("PUT", "/api/me/prefs", { lang });
      const current = identityRef.current;
      if (current && gen === accountGen.current) {
        identityRef.current = { ...current, lang };
        setIdentity(identityRef.current);
      }
    },
  };
}
