/**
 * Changes to the plan's draft, sent through the write queue (lib/write-queue.ts): a change made on a phone with no signal waits
 * on the phone and goes when there is one, like every other traveler write. One kind carries them all: the `PlanOp` says what
 * changes (lib/plan-draft.ts), and the draft store shows it at once. The plan is not part of the people layer's state, so the draft
 * store holds the optimistic copy, with one exception: an Explore option added by hand is shown to the group before any publish, from
 * the people layer's `explore_added` (src/shared/explore-added.ts), so the queue's `apply` puts a quick add there at once, on a phone
 * with no signal too, and keeps it in step with a later edit of that row from this phone.
 *
 * Every write carries the entry's idempotency key (an order, a plain set-to-value PUT, aside): a row's PUT, a new budget row and a
 * delete are operations on the Worker, answered once however often they are sent. Two edits to one row waiting on the phone are
 * chained: when the first is delivered, the second's `base` becomes the stamp the first one made (`rebased`). A refusal comes back
 * to the caller as an `ApiError` whose `body` holds the server's list of problems (400) or the row as it is now (409).
 */
import { useCallback } from "react";
import type { PeopleState } from "@/shared/api";
import type { ImageInfo } from "@/shared/schema";
import { EXPLORE_ADDED_COLLECTION, type ExploreAddedKind, itemOfDraftRow, withAdded } from "@/shared/explore-added";
import { api, ApiError } from "./people-api";
import { usePeople } from "./people";
import { begin, isRowPut, type PlanOp, queueOutcome, rebased, requestOf, type WriteAnswer } from "./plan-draft";
import { defineWrite, writeHeaders } from "./write-queue";

/** The item kind of the collections the quick add writes to. */
const ADDED_KIND: Partial<Record<string, ExploreAddedKind>> = Object.fromEntries(Object.entries(EXPLORE_ADDED_COLLECTION).map(([kind, coll]) => [coll, kind as ExploreAddedKind]));

/** What a plan write changes of the hand-added options the people layer shows: a quick add joins them; an edit of one follows; one no longer an idea leaves. */
export function applyToExploreAdded(s: PeopleState, op: PlanOp): PeopleState {
  if (op.type !== "put") return s;
  const kind = ADDED_KIND[op.coll];
  if (!kind) return s;
  const list = s.explore_added ?? [];
  const held = list.find((e) => e.id === op.key);
  if (!op.quickAdd && !held?.item) return s;
  const item = op.row.status === "suggested" ? itemOfDraftRow({ ...op.row, id: op.key }) : null;
  if (!item) return held ? { ...s, explore_added: list.filter((e) => e.id !== op.key) } : s;
  return { ...s, explore_added: withAdded(list, { id: op.key, kind, details_coming: held?.details_coming ?? true, item }) };
}

/**
 * A place's photo someone uploaded (roadmap O.9) is shown to the group before a publish, from the people layer's `photo_uploads`
 * (worker/plan/photo-uploads.ts): the queue's `apply` puts one there at once, on this phone, and another write to that photo's row follows.
 */
export function applyToPhotoUploads(s: PeopleState, op: PlanOp): PeopleState {
  if ((op.type !== "put" && op.type !== "delete") || op.coll !== "images") return s;
  const list = (s.photo_uploads ?? []).filter((u) => u.item_id !== op.key);
  if (op.type === "delete" || op.row.permission !== "uploaded" || !op.row.file) return list.length === (s.photo_uploads ?? []).length ? s : { ...s, photo_uploads: list };
  const { id: _id, creator: _c, permission: _p, evidence: _e, checked_on: _d, ...photo } = op.row;
  return { ...s, photo_uploads: [...list, { item_id: op.key, photo: photo as unknown as ImageInfo }] };
}

export const planWrite = defineWrite<{ op: PlanOp }, WriteAnswer>("plan.write", {
  apply: (s, a) => applyToPhotoUploads(applyToExploreAdded(s, a.op), a.op),
  // Every request but an order carries the entry's key: a row's PUT is an operation too (H.9), so a retry whose first answer was
  // lost gets that answer back instead of a 409 for the base it already moved. An order is a plain set-to-value PUT, with no key.
  send: (a, key) => {
    const r = requestOf(a.op);
    return api<WriteAnswer>(r.method, r.url, r.body, r.method === "PUT" && !isRowPut(a.op) ? undefined : writeHeaders(key));
  },
  // Two edits to one row made offline: the later one takes its base from the earlier one's answer (H.9, A6).
  rebase: (later, a, result) => {
    if (later.kind !== "plan.write") return later.args;
    const args = later.args as { op: PlanOp };
    const op = rebased(args.op, a.op, result);
    return op === args.op ? later.args : { ...args, op };
  },
  // A budget row added offline shows under a temporary id, and the screens let a person edit or delete it before the server has
  // numbered it. When the add is delivered, the later queued ops that name that id are rewritten with the real one (write-queue.ts,
  // "Temp ids"), in the same stored step, so it holds after a reload too. The draft renames its own waiting copies (plan-draft.ts).
  creates: (a) => (a.op.type === "add-budget" ? a.op.tmp : undefined),
  usageNames: ["plan.write"],
  usage: (a) => ({ name: "plan.write", detail: a.op.type }),
  entity: (a) => ("coll" in a.op ? `plan:${a.op.coll}` : `plan:${a.op.type}`),
  // The draft settles each op by the queue's word on it, with no screen involved (H.7).
  onEvent: (e, a) => {
    if (e.type === "delivered") queueOutcome({ type: "delivered", id: e.id, result: e.result as WriteAnswer | undefined }, a.op);
    else queueOutcome(e as Parameters<typeof queueOutcome>[0], a.op);
  },
});

export interface Written {
  /** Waiting on this phone: the server has not seen it yet. */
  queued: boolean;
  answer?: WriteAnswer;
}

/** What a refusal says: the problems of a 400, or the row a 409 found. */
export interface Refusal {
  status: number;
  /** One line per problem, `field: what is wrong`. */
  problems: string[];
  /** A 409's row as it is now (its fields and `updated_at`). */
  current?: { data?: Record<string, unknown>; body?: string; updated_at?: string } | null;
  message: string;
}

export function refusalOf(e: unknown): Refusal | null {
  if (!(e instanceof ApiError) || !e.fromWorker) return null;
  const body = (e.body ?? {}) as { problems?: unknown; current?: Refusal["current"] };
  const problems = Array.isArray(body.problems) ? body.problems.map(String) : e.status === 400 ? e.message.split("; ").filter(Boolean) : [];
  return { status: e.status, problems, current: body.current, message: e.message };
}

/**
 * Make a change to the draft: shown at once, sent through the queue. Resolves when the server has it, or as soon as it waits on the
 * phone. Rejects when the server refused it, after the screen went back to what the server has: `refusalOf(error)` says why.
 */
export function usePlanWrite(): (op: PlanOp) => Promise<Written> {
  const people = usePeople();
  return useCallback(
    async (op) => {
      const entry = begin(op);
      try {
        const r = await people.write(planWrite, { op });
        if (r.queued) {
          entry.queued();
          return { queued: true };
        }
        entry.settle(r.result ?? {});
        return { queued: false, answer: r.result };
      } catch (e) {
        entry.drop();
        throw e;
      }
    },
    [people],
  );
}
