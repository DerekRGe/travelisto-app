/**
 * The people layer (D1 via /api): backlog, votes, comments, approvals,
 * booking reports, price quotes and checklist ticks.
 *
 *   const people = usePeople();
 *   people.me?.name                         // "Alex" | null when offline / signed out
 *   people.readOnly                         // true -> this person can't change anything (family, preview, not signed in)
 *   people.online                           // false -> server unreachable now; queued writes still work (see below)
 *   people.votesFor(id) / commentsFor(id) / bookingsFor(id) / approvalsFor(csId) / ticksFor(itemId)
 *   people.quotesFor(id) (newest first) / latestQuote(id)
 *   await people.vote(id, 2, { toast })     // optimistic, queued on the phone, sent in order; reverts + toasts on a refusal
 *   await people.write(kind, args, opts)    // any queued write (lib/write-queue.ts: how to add one)
 *   people.expenses / saveExpense / deleteExpense  // also work offline: kept in an outbox, sent when back online
 *
 * If /api/state is unreachable (vite without the worker, offline abroad) the
 * provider falls back to the last cached state from localStorage. Votes, comments, Went/Skip and the other
 * in-trip writes keep working (they wait in the write queue); <ConnectionStatus/> in the shell says what's
 * waiting. Only server-only actions (bookings, prices, uploads) need `online`. It re-checks on focus and every
 * 30–60 s.
 */
import { viewingAsFamily } from "./view-as";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { BookingPaid, BookingRefund, NewBookingRefund, RefundStatus,
  Attachment,
  Approval,
  BacklogItem,
  BacklogPatch,
  BookingReport,
  ChecklistTick,
  Comment,
  Expense,
  InboundEmail,
  Me,
  NewBacklog,
  NewBookingReport,
  NewExpense,
  NewPriceQuote,
  NewPrepCustom,
  PeopleState,
  PrepCustom,
  PrepOverride,
  PrepOverrideScope,
  PrepOverrideState,
  SpendDismissal,
  SpendDismissReason,
  StopOutcome,
  ItemOwner,
  PriceQuote,
  Traveler,
  Vote,
} from "@/shared/api";
import type { StopOrder } from "@/shared/stop-order";
import type { StopEdit } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";
import { useAccountLang, type Lang } from "@/i18n";
import { buildPeopleApi, useMutate } from "./people-actions";
import { sameEmail, useAccountSession } from "./people-session";
import { type Connection, type FailedExpense, useConfirmedState, useExpenseOutbox, useRefresh } from "./people-sync";
import { type RosterPerson, roster } from "./roster";
import { type QueuedWrite, useWriteQueue, type WriteKind, type WriteOptions, type WriteResult } from "./write-queue";
import { tripReadOnly } from "@/shared/api";

// The layers live in their own modules; their public names stay importable from here.
export { friendlyStatus, isConflict } from "./people-api";
export { fileUrl, newClientKey } from "./people-actions";
export { type Connection, type FailedExpense } from "./people-sync";
export type { WriteKind, WriteOptions, WriteResult } from "./write-queue";

export type VoteValue = 2 | 1 | -1;

export interface PeopleApi {
  state: PeopleState | null;
  me: Me | null;
  /** Who is on the trip (owners and travelers) by display name: the server's roster, not a setting. See `roster` for the ids. */
  travelers: Traveler[];
  /** The same people as `{ id, name }` (lib/roster.ts). */
  roster: readonly RosterPerson[];
  /** My account id, even offline (from the last sync): what to compare, never my name. */
  myId: string | null;
  /** Is this person me? Pass the row's id (and its name, for a row cached before ids): ids are compared when both are known (lib/identity.ts). */
  isMe: (id?: string | null, name?: string | null) => boolean;
  /** The name an id is shown under now (a rename shows at once), else `fallback`. */
  personName: (id: string | null | undefined, fallback?: string) => string;
  connection: Connection;
  /**
   * /api/me has confirmed the account shown (or the device proved offline or signed out for the remembered one), and,
   * after a switch, the previous account's private copies are gone. The private plan waits for it, not for /api/state (A4).
   */
  accountConfirmed: boolean;
  /**
   * This person can't change anything: family, "View as family", a preview, or nobody signed in. Never because
   * of the connection: in-trip writes queue on the phone (E1).
   */
  readOnly: boolean;
  /** The opposite of readOnly: a traveler who may write (online or not). */
  canWrite: boolean;
  /** The server answered the last sync. Only server-only actions (bookings, prices, uploads) need it. */
  online: boolean;
  /** ISO time of the last successful sync (also for cached state). */
  syncedAt: string | null;
  refresh: () => Promise<void>;

  votesFor: (targetId: string) => Vote[];
  myVote: (targetId: string) => VoteValue | 0;
  commentsFor: (targetId: string) => Comment[];
  bookingsFor: (targetId: string) => BookingReport[];
  /** Real prices entered for an item, newest first. */
  quotesFor: (targetId: string) => PriceQuote[];
  latestQuote: (targetId: string) => PriceQuote | undefined;
  approvalsFor: (changesetId: string) => Approval[];
  ticksFor: (itemId: string) => ChecklistTick[];
  isTicked: (itemId: string, user?: Traveler) => boolean | undefined;

  // Queued writes (lib/write-queue.ts): shown at once, kept on the phone, sent in order. Each resolves once sent
  // or waiting on the phone (rows then are the optimistic copy); rejects only on a refusal, already rolled back
  // and toasted. `opts.toast` shows a success toast with Undo.
  addBacklog: (b: NewBacklog, opts?: WriteOptions) => Promise<BacklogItem>;
  updateBacklog: (id: string, patch: BacklogPatch, opts?: WriteOptions) => Promise<BacklogItem>;
  deleteBacklog: (id: string, opts?: WriteOptions) => Promise<void>;
  /** value 0 clears my vote. */
  vote: (targetId: string, value: VoteValue | 0, opts?: WriteOptions) => Promise<void>;
  addComment: (targetId: string, body: string, opts?: WriteOptions) => Promise<Comment>;
  deleteComment: (id: string, opts?: WriteOptions) => Promise<void>;
  /** `choice` is the picked option id when decision is "choose" (a group decision). */
  approve: (changesetId: string, decision: Approval["decision"], note?: string, choice?: string, opts?: WriteOptions) => Promise<Approval>;
  /** Pass the same `client_key` when retrying the same report, so it can't be saved twice (one is made if left out). */
  reportBooking: (b: NewBookingReport) => Promise<BookingReport>;
  /** Correct a booking in place (whoever reported it or anyone it covers). */
  /** `expected_version`: the booking's `version` that was shown; a booking changed since then is refused (409). */
  editBooking: (id: string, b: NewBookingReport & { expected_version?: number }) => Promise<BookingReport>;
  /** Cancel a reservation: coverage ends, but its payment remains until money is refunded. */
  cancelBooking: (id: string, note?: string) => Promise<BookingReport>;
  /**
   * "Paid": what was still to pay on a booking (src/shared/to-pay.ts) becomes a real payment, at the rate locked on
   * `paid_on`. A pay-later booking becomes that payment; a deposit's balance is a new payment on the same ticket.
   */
  payBooking: (id: string, b: BookingPaid) => Promise<BookingReport>;
  addRefund: (bookingId: string, input: NewBookingRefund) => Promise<BookingRefund>;
  setRefundStatus: (bookingId: string, refundId: string, status: RefundStatus, refundedOn?: string) => Promise<BookingRefund>;
  removeRefund: (bookingId: string, refundId: string) => Promise<void>;
  addQuote: (q: NewPriceQuote) => Promise<PriceQuote>;
  deleteQuote: (id: string) => Promise<void>;
  tick: (itemId: string, done: boolean, opts?: WriteOptions) => Promise<void>;
  /** "Not needed" / "No deadline" on a prep task, for the group or just me; null clears it. */
  setPrepOverride: (taskId: string, scope: PrepOverrideScope, state: PrepOverrideState | null, opts?: WriteOptions) => Promise<void>;
  /** Prep overrides (everyone's) and tasks added in the app (the group's and mine). */
  prepOverrides: PrepOverride[];
  prepCustom: PrepCustom[];
  addPrepTask: (t: NewPrepCustom, opts?: WriteOptions) => Promise<PrepCustom>;
  /** Who a group task added in the app is for: named travelers by account id, or null for everyone (whoever added it, or an owner). */
  setPrepAudience: (id: string, audienceIds: string[] | null, opts?: WriteOptions) => Promise<void>;
  removePrepTask: (id: string, opts?: WriteOptions) => Promise<void>;
  /** My hidden "Did you pay for …?" prompts on Spend (lib/spend-prompts.ts). */
  spendDismissals: SpendDismissal[];
  /** Hide that prompt for me (someone else paid, or I'm not doing it); null brings it back. */
  setSpendDismissal: (itemId: string, reason: SpendDismissReason | null, opts?: WriteOptions) => Promise<void>;
  /** Optional stops the group marked Went or Skipped (src/shared/stops.ts), by stop key. */
  stopOutcomes: ReadonlyMap<string, StopOutcome>;
  /** Mark an optional stop Went (`done`) or Skipped for everyone; null: not decided yet. */
  setStopOutcome: (stopKey: string, outcome: StopOutcomeState | null, opts?: WriteOptions) => Promise<void>;
  /** Who is booking each to-book item (migration 0039), by item id. Travelers only. */
  itemOwners: ReadonlyMap<string, ItemOwner>;
  /** Claim an item, hand it to another traveler, or release it (null). Queued, with Undo. */
  setItemOwner: (itemId: string, owner: string | null, opts?: WriteOptions) => Promise<void>;
  /** Days the group dragged into a new order (src/shared/stop-order.ts), by date. */
  stopOrders: ReadonlyMap<string, StopOrder>;
  /** Save a day's stops in a new order for everyone (stop keys); null puts it back in the plan's order. */
  setStopOrder: (date: string, order: string[] | null, opts?: WriteOptions) => Promise<void>;
  /** Today's and tomorrow's stops changed at once (src/shared/stop-edits.ts; send with people.write and lib/stop-edit-writes.ts). */
  stopEdits: readonly StopEdit[];
  /** Send any queued write (lib/write-queue.ts explains how to define one). */
  write: <A, R>(kind: WriteKind<A, R>, args: A, opts?: WriteOptions) => Promise<WriteResult<R>>;
  /** Writes waiting on this phone for the server (not counting spends, nor parked ones). */
  pendingWrites: number;
  /** Writes set aside as "couldn't be sent" (lib/write-queue.ts): kept and shown until Retry or Discard. */
  parkedWrites: readonly QueuedWrite[];
  /** Writes a newer app version made that this one can't send: kept, and sent once the app is updated (lib/write-queue.ts). */
  needsUpdateWrites: readonly QueuedWrite[];
  /** Send every parked write again, in order. */
  retryParkedWrites: () => Promise<void>;
  /** Drop every parked write and undo its change on this phone. */
  discardParkedWrites: () => Promise<void>;
  /** Drop every write that needs an update (never sent), undo any change it showed on this phone, and send what it held. */
  discardNeedsUpdateWrites: () => Promise<void>;

  /** Spend and settle up, newest first, including spends saved offline that haven't synced yet. */
  expenses: Expense[];
  /** Ids of spends (or deletions) waiting in this phone's outbox. */
  pendingExpenseIds: Set<string>;
  /** Who I am, even offline (from the last sync). Spends can be added offline. */
  myName: Traveler | null;
  /** Create (no id) or edit (with id). Works offline: `queued` is true when it's waiting in the outbox (it toasts that itself). */
  saveExpense: (e: NewExpense, id?: string) => Promise<{ row: Expense; queued: boolean }>;
  deleteExpense: (id: string) => Promise<void>;
  /** Queued spends (or deletions) the server refused. Kept on this phone until retried, corrected (save it again) or discarded. */
  failedExpenses: FailedExpense[];
  retryFailedExpense: (rev: string) => Promise<void>;
  discardFailedExpense: (rev: string) => Promise<void>;
  /** Another device got there first: take what's there now, or re-apply this edit on top as a new revision. */
  resolveConflict: (rev: string, choice: "latest" | "mine") => Promise<void>;
  emails: InboundEmail[];
  /** Tickets and booking files (metadata; open at fileUrl(id)). */
  attachments: Attachment[];
  filesFor: (targetId: string) => Attachment[];
  /** With `newBooking`, a ticket with no confirmation number yet also creates its "Details to come" booking (one request). */
  uploadFile: (targetId: string, file: File, opts?: { newBooking?: { clientKey: string; travelers?: string } }) => Promise<Attachment>;
  deleteFile: (id: string) => Promise<void>;
  /** Only travelers see the people layer; family members can view the plan only. */
  isTraveler: boolean;
  /** A family member: read-only, no bookings, budget, prices or people layer. */
  isFamily: boolean;
  /** Whoever is signed in, family included (`me` is travelers only). */
  viewer: Me | null;
  /** Changes whenever the signed-in account or its role does (useJournal checks its work against it). */
  accountGeneration: number;
  /** Forget this account's private data on this device, then end the Cloudflare Access session. */
  signOut: () => Promise<void>;
  /** Save the app's language to this person's account (family members too). */
  saveLang: (lang: Lang) => Promise<void>;
}

const Ctx = createContext<PeopleApi | null>(null);

/** A traveler using "View as family" (lib/view-as.ts): the screens get what a family member would. */
const asPreview = (api: PeopleApi): PeopleApi => (viewingAsFamily() && api.isTraveler ? { ...api, isTraveler: false, isFamily: true, me: null, readOnly: true, canWrite: false, state: null } : api);

export function PeopleProvider({ children }: { children: ReactNode }) {
  const { identity, setIdentity, identityRef, accountGen, resets, setAccount, confirmedEmail, confirmAccount } = useAccountSession();
  const accountConfirmed = !!identity && !!confirmedEmail && sameEmail(confirmedEmail, identity.email);
  const [connection, setConnection] = useState<Connection>("loading");
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const { state, baseRef, pending, settled, settleSeq, setBase, addPending, dropPending, confirm } = useConfirmedState({ identityRef, accountGen, resets });
  const { outbox, outboxRef, setOutboxState, queueReadable, directInFlight, beginDirect, endDirect, supersededRevs, onOutboxChain, setOutbox, loadQueued, pruneSettled, withExpense, noteRateLimit, flushOutbox, flushRef } =
    useExpenseOutbox({ identityRef, accountGen, resets, confirm, setConnection });
  const { refresh, refreshRef } = useRefresh({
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
  });

  // Family accounts are authenticated but intentionally have no collaboration
  // identity: existing UI already uses `me` to reveal mutation affordances.
  // Not gated on the connection (E1): offline or still loading, a traveler keeps every in-trip control.
  const me = identity && (identity.role ?? "traveler") === "traveler" ? identity : null;
  const canWrite = !!me && !tripReadOnly(me);
  const readOnly = !canWrite;

  const mutate = useMutate({ accountGen, identityRef, baseRef, pending, addPending, dropPending, confirm, setConnection, refreshRef });
  const { writes, write, retryParked, discardParked, discardNeedsUpdate } = useWriteQueue({ identity, identityRef, accountGen, resets, baseRef, pending, addPending, dropPending, confirm, connection, syncedAt, setConnection, refreshRef, onChain: onOutboxChain });

  const value = useMemo<PeopleApi>(
    () =>
      asPreview({
        ...buildPeopleApi({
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
      }),
        accountConfirmed,
      }),
    [accountConfirmed, write, writes, retryParked, discardParked, discardNeedsUpdate, canWrite, state, identity, me, connection, readOnly, syncedAt, refresh, mutate, outbox, setOutbox, addPending, dropPending, confirm, withExpense, directInFlight, beginDirect, endDirect, noteRateLimit, identityRef, setIdentity, accountGen, baseRef, pending, outboxRef, queueReadable, supersededRevs, flushRef, onOutboxChain],
  );

  useAccountLang(identity?.lang);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The people layer, or null outside <PeopleProvider> (content overlays use this, so they work in tests too). */
export const useOptionalPeople = (): PeopleApi | null => useContext(Ctx);

export function usePeople(): PeopleApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePeople must be used inside <PeopleProvider>");
  return v;
}

/** "Alex" -> "D". Distinct initials for the three of us. */
export const initials = (name: string) => name.trim().charAt(0).toUpperCase();

/** The roles first; the last two are fixed fills (src/index.css) with dark values, under white initials (Avatar). */
const TONES = ["var(--accent)", "var(--positive)", "var(--highlight)", "var(--person-4)", "var(--person-5)"];
/** A small stable number from a string (FNV-1a). */
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/**
 * The roster's colours: each person's own (from their id), or the next free one when someone else on the trip has it, so no two people
 * look alike until there are more of them than colours. In the order of their ids, so a rename or a new order of names changes nothing.
 */
let given: { for: ReturnType<typeof roster>; tones: Map<string, string> } | undefined;
function rosterTones(): Map<string, string> {
  const people = roster();
  if (given?.for === people) return given.tones;
  const tones = new Map<string, string>();
  const taken = new Set<number>();
  for (const key of people.map((p) => p.id ?? p.name).sort()) {
    let n = hash(key) % TONES.length;
    if (taken.size < TONES.length) while (taken.has(n)) n = (n + 1) % TONES.length;
    taken.add(n);
    tones.set(key, TONES[n]);
  }
  given = { for: people, tones };
  return tones;
}

/**
 * A stable soft colour per traveler (avatars, vote chips), from the person's ACCOUNT ID, so a rename does not change it. Pass the id when
 * you have it; with only a name, the id is looked up on the roster (and someone not on it gets a neutral grey).
 */
export function travelerTone(nameOrId: string, id?: string | null): string {
  const key = id ?? roster().find((p) => p.id === nameOrId || p.name === nameOrId)?.id ?? roster().find((p) => p.name === nameOrId)?.name;
  return key ? (rosterTones().get(key) ?? TONES[hash(key) % TONES.length]) : "var(--ink-3)";
}

/** The same colour as a fill under on-accent text (avatars). */
export function travelerFill(name: string, id?: string | null): string {
  return travelerTone(name, id).replace(/^var\(--(accent|positive|highlight)\)$/, "var(--$1-fill)");
}
