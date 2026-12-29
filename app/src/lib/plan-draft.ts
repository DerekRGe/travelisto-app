/**
 * The plan's draft, as the edit screens hold it (roadmap 3.3): loaded once from `GET /api/plan/draft`, changed on screen at once
 * when a write is made, and loaded again after a publish or a conflict.
 *
 *   const draft = useDraft();                       // { status, data, waiting, reload }
 *   const row = draft.data?.source.items.restaurants.rows.find(...)
 *
 * Everything a person can change is a `PlanOp`: one value that says what changes (so the screen can show it before the server
 * answers), and what request carries it (`requestOf`, so the write queue sends exactly that). The store keeps the server's draft
 * and the ops still waiting on top of it. An op leaves the list when the server took it (`settle`, which also folds in the new
 * `updated_at` of the row) or refused it (`drop`: the screen goes back to what the server has). A reload keeps the waiting ops
 * on screen, so an edit made offline does not vanish when the draft is read again.
 */
import { useMemo, useSyncExternalStore } from "react";
import type { DraftAnswer, PlanStamps, StampedPart } from "@/shared/plan/draft";
import { ITEM_KIND, type ItemCollection, type PlanSource, type Row } from "@/shared/plan/source";
import { api } from "./people-api";
import { collectionOf, type CollectionId } from "./plan-fields";
import { takenIds } from "./plan-names";

/** The draft the screens read: the source, and the stamps with the budget rows' keys as text. */
export interface DraftData {
  source: PlanSource;
  version: number | null;
  unpublished: number;
  stamps: PlanStamps["stamps"];
  budgetIds: string[];
}

type Doc = Record<string, unknown>;

export type PlanOp =
  /** A row of a table (an item, a prep task, a photo's record, a budget row, an alias, a retired fact). `key`: its key (an alias's is `id/alias`). */
  | { type: "put"; coll: CollectionId; key: string; row: Row; base?: string; quickAdd?: string }
  | { type: "add-budget"; tmp: string; row: Row }
  | { type: "put-doc"; coll: "days" | "changesets"; key: string; data: Doc; body: string; base?: string }
  | { type: "put-page"; key: string; data: Doc; body: string; base?: string }
  | { type: "put-note"; key: string; body: string; base?: string }
  | { type: "delete"; coll: CollectionId; key: string }
  | { type: "order"; coll: CollectionId; ids: string[] };

export interface Request {
  method: "PUT" | "POST" | "DELETE";
  url: string;
  body?: unknown;
}

const seg = (s: string) => encodeURIComponent(s);
const path = (s: string) => s.split("/").map(seg).join("/");

/** The part of `PlanSource` a table collection is, and the column that keys its rows. */
const TABLE: Partial<Record<CollectionId, { part: "prepTasks" | "prepTips" | "images" | "aliases" | "retiredFacts" | "budget"; stamp: StampedPart }>> = {
  "prep-tasks": { part: "prepTasks", stamp: "prep-tasks" },
  "prep-tips": { part: "prepTips", stamp: "prep-tips" },
  images: { part: "images", stamp: "images" },
  aliases: { part: "aliases", stamp: "items" },
  "retired-facts": { part: "retiredFacts", stamp: "items" },
  budget: { part: "budget", stamp: "budget" },
};

/** A row's key as the write routes take it. */
export function rowKey(coll: CollectionId, row: Row): string {
  if (coll === "aliases") return `${row.id}/${row.alias}`;
  if (coll === "retired-facts") return row.pattern ?? "";
  return row.id ?? "";
}

/** The request that carries an op to the server (src/worker/plan/routes.ts). */
export function requestOf(op: PlanOp): Request {
  switch (op.type) {
    case "put": {
      const c = collectionOf(op.coll);
      if (!c) throw new Error(`No such collection: ${op.coll}`);
      const base = op.base ? { base: op.base } : {};
      if (c.shape === "item") return { method: "PUT", url: `/api/plan/items/${seg(op.key)}`, body: { kind: ITEM_KIND[c.item as ItemCollection], data: op.row, ...base, ...(op.quickAdd ? { quick_add: true } : {}) } };
      const key = op.coll === "aliases" ? op.key.split("/").map(seg).join("/") : seg(op.key);
      return { method: "PUT", url: `/api/plan/${c.api}/${key}`, body: { data: op.row, ...base } };
    }
    case "add-budget":
      return { method: "POST", url: "/api/plan/budget", body: { data: op.row } };
    case "put-doc":
      return { method: "PUT", url: `/api/plan/${op.coll}/${seg(op.key)}`, body: { data: op.data, body: op.body, ...(op.base ? { base: op.base } : {}) } };
    case "put-page":
      return { method: "PUT", url: `/api/plan/pages/${path(op.key)}`, body: { data: op.data, body: op.body, ...(op.base ? { base: op.base } : {}) } };
    case "put-note":
      return { method: "PUT", url: `/api/plan/notes/${path(op.key)}`, body: { body: op.body, ...(op.base ? { base: op.base } : {}) } };
    case "delete": {
      const c = collectionOf(op.coll);
      if (!c) throw new Error(`No such collection: ${op.coll}`);
      const key = op.coll === "aliases" ? op.key.split("/").map(seg).join("/") : op.coll === "pages" || op.coll === "notes" ? path(op.key) : seg(op.key);
      return { method: "DELETE", url: `/api/plan/${c.api}/${key}` };
    }
    case "order":
      return { method: "PUT", url: `/api/plan/order/${seg(op.coll)}`, body: { ids: op.ids } };
  }
}

// ---------- applying an op to the draft ----------

const upsert = (rows: Row[], match: (r: Row) => boolean, row: Row): Row[] => {
  const i = rows.findIndex(match);
  return i === -1 ? [...rows, row] : rows.map((r, j) => (j === i ? row : r));
};

function reordered<T>(list: T[], keyOf: (x: T) => string, ids: string[]): T[] {
  const by = new Map(list.map((x) => [keyOf(x), x]));
  const out = ids.flatMap((id) => (by.has(id) ? [by.get(id) as T] : []));
  return out.length === list.length ? out : list;
}

/** The draft with an op made. Pure: the same call gives the same draft. */
export function applyOp(d: DraftData, op: PlanOp): DraftData {
  const s = d.source;
  switch (op.type) {
    case "put": {
      const c = collectionOf(op.coll);
      if (c?.shape === "item" && c.item) {
        // An addition cannot cover an existing row. A later offline edit of the addition sees its temporary stamp.
        if (op.quickAdd && takenIds(s).has(op.key)) return d;
        if (op.base?.startsWith("quick-add:") && d.stamps.items[op.key] !== op.base) return d;
        const t = s.items[c.item];
        const source = { ...s, items: { ...s.items, [c.item]: { ...t, present: true, rows: upsert(t.rows, (r) => r.id === op.key, op.row) } } };
        const stamps = op.quickAdd ? { ...d.stamps, items: { ...d.stamps.items, [op.key]: op.quickAdd } } : d.stamps;
        return { ...d, source, stamps };
      }
      const tb = TABLE[op.coll];
      if (!tb) return d;
      const t = s[tb.part];
      return { ...d, source: { ...s, [tb.part]: { ...t, present: true, rows: upsert(t.rows, (r) => (op.coll === "budget" ? d.budgetIds[t.rows.indexOf(r)] === op.key : rowKey(op.coll, r) === op.key), op.row) } } };
    }
    case "add-budget":
      return { ...d, source: { ...s, budget: { ...s.budget, present: true, rows: [...s.budget.rows, op.row] } }, budgetIds: [...d.budgetIds, op.tmp] };
    case "put-doc": {
      const name = `${op.key}.md`;
      const list = op.coll === "days" ? s.days : s.changesets;
      const i = list.findIndex((x) => (op.coll === "days" ? x.name === name : String(x.data.id) === op.key));
      const next = { name: i === -1 ? name : list[i].name, data: op.data, body: op.body };
      const rows = i === -1 ? [...list, next] : list.map((x, j) => (j === i ? next : x));
      return { ...d, source: { ...s, [op.coll]: rows } };
    }
    case "put-page": {
      const i = s.pages.findIndex((p) => p.path === op.key);
      const next = { path: op.key, data: op.data, body: op.body, ...(i === -1 ? {} : s.pages[i].updated ? { updated: s.pages[i].updated } : {}) };
      return { ...d, source: { ...s, pages: i === -1 ? [...s.pages, next] : s.pages.map((p, j) => (j === i ? next : p)) } };
    }
    case "put-note": {
      const i = s.notes.findIndex((n) => n.path === op.key);
      const next = { path: op.key, body: op.body };
      return { ...d, source: { ...s, notes: i === -1 ? [...s.notes, next] : s.notes.map((n, j) => (j === i ? next : n)) } };
    }
    case "delete": {
      const c = collectionOf(op.coll);
      if (c?.shape === "item" && c.item) {
        const t = s.items[c.item];
        return { ...d, source: { ...s, items: { ...s.items, [c.item]: { ...t, rows: t.rows.filter((r) => r.id !== op.key) } } } };
      }
      if (op.coll === "days") return { ...d, source: { ...s, days: s.days.filter((x) => x.name !== `${op.key}.md`) } };
      if (op.coll === "changesets") return { ...d, source: { ...s, changesets: s.changesets.filter((x) => String(x.data.id) !== op.key) } };
      if (op.coll === "pages") return { ...d, source: { ...s, pages: s.pages.filter((p) => p.path !== op.key) } };
      if (op.coll === "notes") return { ...d, source: { ...s, notes: s.notes.filter((n) => n.path !== op.key) } };
      const tb = TABLE[op.coll];
      if (!tb) return d;
      const t = s[tb.part];
      const keep = t.rows.map((r, i) => (op.coll === "budget" ? d.budgetIds[i] !== op.key : rowKey(op.coll, r) !== op.key));
      return { ...d, source: { ...s, [tb.part]: { ...t, rows: t.rows.filter((_, i) => keep[i]) } }, budgetIds: op.coll === "budget" ? d.budgetIds.filter((_, i) => keep[i]) : d.budgetIds };
    }
    case "order": {
      const c = collectionOf(op.coll);
      if (c?.shape === "item" && c.item) {
        const t = s.items[c.item];
        return { ...d, source: { ...s, items: { ...s.items, [c.item]: { ...t, rows: reordered(t.rows, (r) => r.id, op.ids) } } } };
      }
      const tb = TABLE[op.coll];
      if (!tb) return d;
      const t = s[tb.part];
      if (op.coll === "budget") {
        const pairs = t.rows.map((r, i) => ({ r, id: d.budgetIds[i] }));
        const next = reordered(pairs, (p) => p.id, op.ids);
        return { ...d, source: { ...s, budget: { ...t, rows: next.map((p) => p.r) } }, budgetIds: next.map((p) => p.id) };
      }
      return { ...d, source: { ...s, [tb.part]: { ...t, rows: reordered(t.rows, (r) => rowKey(op.coll, r), op.ids) } } };
    }
  }
}

/** What the server answered to a write: `updated_at`, `revision` and `changed` of a put, `id` of an added budget row. */
export interface WriteAnswer {
  id?: string;
  changed?: boolean;
  updated_at?: string;
  revision?: number;
  removed?: boolean;
}

/** The row a conditional put names (its kind of op, collection and key), or null for an op that carries no `base`. */
function rowOf(op: PlanOp): string | null {
  switch (op.type) {
    case "put":
      return `put ${op.coll} ${op.key}`;
    case "put-doc":
      return `doc ${op.coll} ${op.key}`;
    case "put-page":
      return `page ${op.key}`;
    case "put-note":
      return `note ${op.key}`;
    default:
      return null;
  }
}

/** Is this op a set-to-value PUT of one row (the write routes take an idempotency key on it, roadmap H.9)? */
export const isRowPut = (op: PlanOp): boolean => rowOf(op) !== null;

/**
 * Two edits to one row made before either reached the server (roadmap H.9, audit A6): both were read at the same stamp, so the second's
 * `base` is the stamp the first one moved. When the first is delivered, a later queued op on the same row that still names the first's
 * base is chained to the first's answer: its `base` becomes the `updated_at` the server gave the first. Anything else is left as it is,
 * so an op read at another stamp (or a row changed in between by someone else) is still checked against what it saw, and conflicts.
 * Pure: returns `later` itself when nothing changes. Only ops not yet sent are passed here (the queue sends in order).
 */
export function rebased(later: PlanOp, done: PlanOp, answer: WriteAnswer): PlanOp {
  const row = rowOf(done);
  if (row === null || rowOf(later) !== row || !answer.updated_at) return later;
  if (later.type === "put" && later.quickAdd) return later;
  const base = (later as { base?: string }).base;
  const previous = done.type === "put" && done.quickAdd ? done.quickAdd : (done as { base?: string }).base;
  if (base !== previous || base === answer.updated_at) return later;
  return { ...later, base: answer.updated_at } as PlanOp;
}

const stampPart = (op: PlanOp): StampedPart | null => {
  switch (op.type) {
    case "put":
      return collectionOf(op.coll)?.shape === "item" ? "items" : (TABLE[op.coll]?.stamp ?? null);
    case "add-budget":
      return "budget";
    case "put-doc":
      return op.coll;
    case "put-page":
      return "pages";
    case "put-note":
      return "notes";
    case "delete":
    case "order":
      return null;
  }
};

/** The server took the op: the row's new stamp, one more change not published when it changed anything, and a new budget row's real key. */
export function settleOp(d: DraftData, op: PlanOp, answer: WriteAnswer): DraftData {
  const unpublished = d.unpublished + (answer.changed === false ? 0 : 1);
  const part = stampPart(op);
  if (op.type === "add-budget" && answer.id) {
    return { ...d, unpublished, budgetIds: d.budgetIds.map((id) => (id === op.tmp ? (answer.id as string) : id)), stamps: { ...d.stamps, budget: { ...d.stamps.budget, ...(answer.updated_at ? { [answer.id]: answer.updated_at } : {}) } } };
  }
  if (op.type === "delete" && part === null) {
    const p = deletedPart(op);
    if (p) {
      const { [op.key]: _gone, ...rest } = d.stamps[p];
      return { ...d, unpublished, stamps: { ...d.stamps, [p]: rest } };
    }
  }
  if (part && "key" in op && answer.updated_at) return { ...d, unpublished, stamps: { ...d.stamps, [part]: { ...d.stamps[part], [op.key]: answer.updated_at } } };
  return { ...d, unpublished };
}

function deletedPart(op: PlanOp & { type: "delete" }): StampedPart | null {
  const c = collectionOf(op.coll);
  if (c?.shape === "item") return "items";
  if (op.coll === "days" || op.coll === "changesets" || op.coll === "pages" || op.coll === "notes") return op.coll;
  return TABLE[op.coll]?.stamp ?? null;
}

// ---------- the store ----------

const NO_STAMPS: PlanStamps["stamps"] = { items: {}, "prep-tasks": {}, "prep-tips": {}, images: {}, days: {}, changesets: {}, pages: {}, notes: {}, budget: {} };

export interface DraftState {
  status: "idle" | "loading" | "ready" | "error";
  /** What the server has. */
  base?: DraftData;
  error?: Error;
  /** Ops made and not yet answered, oldest first. */
  waiting: WaitingOp[];
}

/** An op made and not yet answered. `qid`: its write in the queue, once it has one. `parked`: the queue set it aside ("couldn't be sent"); it stays shown. */
export interface WaitingOp {
  n: number;
  op: PlanOp;
  queued?: boolean;
  parked?: boolean;
  qid?: string;
}

let state: DraftState = { status: "idle", waiting: [] };
let counter = 0;
/** Bumped by every read and by a reset: only the newest read may land. */
let generation = 0;
/** Bumped by a reset only (another account): an op begun before it can no longer change what is shown. */
let account = 0;
const subs = new Set<() => void>();
const set = (s: DraftState) => {
  state = s;
  for (const f of subs) f();
};

/** The server's answer as the screens hold it. */
export function fromAnswer(a: DraftAnswer): DraftData {
  return { source: a.source, version: a.version, unpublished: a.unpublished, stamps: a.stamps ?? NO_STAMPS, budgetIds: (a.budgetIds ?? []).map(String) };
}

/** What the screens show: the server's draft with every waiting op made. */
export function viewOf(s: DraftState): DraftData | undefined {
  return s.base && s.waiting.reduce((d, w) => applyOp(d, w.op), s.base);
}

export async function loadDraft(): Promise<void> {
  const mine = ++generation;
  if (state.status !== "ready") set({ ...state, status: "loading" });
  try {
    const answer = await api<DraftAnswer>("GET", "/api/plan/draft");
    if (mine === generation) set({ ...state, status: "ready", base: fromAnswer(answer), error: undefined });
  } catch (e) {
    if (mine !== generation) return;
    const error = e instanceof Error ? e : new Error(String(e));
    set(state.base ? { ...state, status: "ready", error } : { ...state, status: "error", error });
  }
}

/** Show an op at once. Returns what to call with the server's answer (`settle`) or its refusal (`drop`). */
export function begin(op: PlanOp): { settle: (a: WriteAnswer) => void; drop: () => void; queued: () => void } {
  const n = ++counter;
  const mine = account;
  set({ ...state, waiting: [...state.waiting, { n, op }] });
  // An answer for the account this op was made under: after a reset it belongs to nobody on screen (A5).
  const leave = (fold?: (d: DraftData) => DraftData) => {
    // Gone already (the queue reported its outcome first): nothing left to fold in.
    if (mine !== account || !state.waiting.some((w) => w.n === n)) return;
    set({ ...state, base: state.base && fold ? fold(state.base) : state.base, waiting: state.waiting.filter((w) => w.n !== n) });
  };
  return {
    settle: (a) => leave((d) => settleOp(applyOp(d, op), op, a)),
    drop: () => leave(),
    /** It waits on the phone: it stays shown until the queue reports its outcome (`queueOutcome`). */
    queued: () => {
      if (mine === account) set({ ...state, waiting: state.waiting.map((w) => (w.n === n ? { ...w, queued: true } : w)) });
    },
  };
}

/**
 * What the write queue reports about one queued plan op (lib/plan-writes.ts passes it on; the queue calls it from the account's
 * lifecycle, not from a screen). Each op is settled by its own outcome, so it does not matter which screen is open, or whether
 * any is:
 *   added      it has a queue id; after a reload the op is shown again from the stored queue
 *   delivered  the server took it: its answer is folded in, and the draft is read again if it waited on the phone
 *   parked     set aside as "couldn't be sent": it stays shown, marked, until Retry or Discard
 *   unparked   Retry: it is waiting again
 *   refused    the server said no: it leaves, the screen goes back to what the server has
 *   removed    undone, discarded, or sent from another tab: it leaves (and the draft is read again in the last case)
 * The queue only reports ops of the account on screen, and `resetDraft` forgets the rest, so one account's op can't reach another's draft.
 */
export type QueueOutcome =
  | { type: "added"; id: string }
  | { type: "delivered"; id: string; result?: WriteAnswer }
  | { type: "parked"; id: string }
  | { type: "unparked"; id: string }
  | { type: "refused"; id: string }
  | { type: "removed"; id: string; why: "cancelled" | "discarded" | "gone" };

/** The op with a temporary id replaced by the real one wherever it names it (the same text swap the write queue makes, write-queue.ts `renameIn`). */
function renamedOp(op: PlanOp, from: string, to: string): PlanOp {
  const text = JSON.stringify(op);
  return text.includes(from) ? (JSON.parse(text.split(from).join(to)) as PlanOp) : op;
}

export function queueOutcome(e: QueueOutcome, op: PlanOp): void {
  const own = state.waiting.find((w) => w.qid === e.id);
  switch (e.type) {
    case "added": {
      if (own) return;
      // Made on this screen a moment ago: it is the op already shown (same object). Otherwise it came back from storage after a reload.
      const mine = state.waiting.find((w) => !w.qid && w.op === op);
      if (mine) set({ ...state, waiting: state.waiting.map((w) => (w === mine ? { ...w, qid: e.id } : w)) });
      else set({ ...state, waiting: [...state.waiting, { n: ++counter, op, qid: e.id, queued: true }] });
      return;
    }
    case "parked":
    case "unparked":
      if (own) set({ ...state, waiting: state.waiting.map((w) => (w === own ? { ...w, parked: e.type === "parked" } : w)) });
      return;
    case "delivered": {
      if (!own) return;
      // A budget row added offline took the server's id: the ops still waiting that name its temporary id follow it, as the queue's
      // stored copies do (lib/plan-writes.ts `creates`), or they would show a second row until they are delivered.
      const real = e.result?.id;
      const waiting = state.waiting.filter((w) => w !== own).map((w) => {
        if (own.op.type === "add-budget" && real && real !== own.op.tmp) return { ...w, op: renamedOp(w.op, own.op.tmp, real) };
        if (own.op.type === "put" && own.op.quickAdd && e.result) return { ...w, op: rebased(w.op, own.op, e.result) };
        return w;
      });
      set({ ...state, base: state.base && settleOp(applyOp(state.base, own.op), own.op, e.result ?? {}), waiting });
      if (own.queued) void loadDraft();
      return;
    }
    case "refused":
    case "removed":
      if (!own) return;
      set({ ...state, waiting: state.waiting.filter((w) => w !== own) });
      if (e.type === "removed" && e.why === "gone") void loadDraft();
      return;
  }
}

/**
 * Forget everything (another account, or signed out). The account lifecycle calls it (people-session.ts: setAccount and
 * clearPrivateSession), whether or not an edit screen is open: a read still on its way can't land, an op still waiting
 * can't come back, and the next screen to ask reads the draft afresh.
 */
export function resetDraft(): void {
  generation++;
  account++;
  set({ status: "idle", waiting: [] });
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

/** What the store holds now. */
export const draftState = (): DraftState => state;

export function useDraft() {
  const s = useSyncExternalStore(subscribe, draftState);
  const data = useMemo(() => viewOf(s), [s]);
  // Several screens render useDraft() in the same pass while the store is still "idle". Each queues this, so the first load
  // marks the store "loading" and the others see that and stay out: one request, not one per consumer (roadmap Q.18).
  if (s.status === "idle") queueMicrotask(() => state.status === "idle" && void loadDraft());
  /** Changes made and not published: what the server counted, and what is still on its way. */
  const changes = (s.base?.unpublished ?? 0) + s.waiting.length;
  return { status: s.status, data, error: s.error, changes, onPhone: s.waiting.filter((w) => w.queued && !w.parked).length, parked: s.waiting.filter((w) => w.parked).length, reload: () => void loadDraft() };
}


// ---------- check and publish ----------

export interface CheckAnswer {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export const checkDraft = (): Promise<CheckAnswer> => api<CheckAnswer>("POST", "/api/plan/check");

export interface PublishAnswer {
  version: number;
  warnings: string[];
  changes: number;
}

/** Publishes the draft as the next version, then reads the draft again. Refused (422) with the list of what failed, or (409) when nothing changed. */
export async function publishDraft(summary: string): Promise<PublishAnswer> {
  const answer = await api<PublishAnswer>("POST", "/api/plan/publish", summary.trim() ? { summary: summary.trim() } : {});
  await loadDraft();
  return answer;
}
