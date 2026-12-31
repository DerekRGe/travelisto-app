/**
 * The people layer's queued writes (lib/write-queue.ts): defined once here, so a write still waiting on the phone
 * after a reload is shown again before it's sent. PeopleApi's methods (people-actions.ts) send these; a new
 * in-trip write is defined here the same way. Kinds are stored with each waiting write: never rename one.
 */
import type { Approval, BacklogItem, BacklogPatch, CheckIn, ItemOwner, BacklogStatus, ChecklistTick, Comment, NewBacklog, NewPrepCustom, PeopleState, PrepCustom, PrepOverride, PrepOverrideScope, PrepOverrideState, SpendDismissal, SpendDismissReason, StopOutcome } from "@/shared/api";
import type { StopOrder } from "@/shared/stop-order";
import type { StopOutcomeState } from "@/shared/stops";
import { api } from "./people-api";
import { defineWrite, type Inverse, undoWith, type WriteKind, writeHeaders } from "./write-queue";
// Send feedback (roadmap U.7) is defined in its own file with the direct send; importing it here registers it with every other write.
import "./feedback-write";
// Who a to-book item is for (issue #76): its own file, registered here with the rest.
import "./booking-party-write";

const enc = encodeURIComponent;
const stamp = () => new Date().toISOString();
const upsert = <T,>(list: T[], match: (x: T) => boolean, row: T) => {
  const i = list.findIndex(match);
  return i === -1 ? [...list, row] : list.map((x, j) => (j === i ? row : x));
};
/** Put a confirmed row in place of its optimistic temp row or an older copy, or add it. */
export function placeRow<T extends { id: string }>(list: T[], tempId: string | null, row: T, at: "start" | "end" = "end"): T[] {
  if (tempId && list.some((x) => x.id === tempId)) return list.filter((x) => x.id !== row.id).map((x) => (x.id === tempId ? row : x));
  if (list.some((x) => x.id === row.id)) return list.map((x) => (x.id === row.id ? row : x));
  return at === "start" ? [row, ...list] : [...list, row];
}
/** A row shown before the server gave it an id. Its delete stays hidden until then (CommentThread). */
export const tmpId = () => `tmp-${Math.random().toString(36).slice(2, 10)}`;

// ---- votes ----
export const voteWrite = defineWrite<{ target_id: string; value: 2 | 1 | -1 | 0 }>("vote", {
  apply: (st, a, { user }) => {
    const others = st.votes.filter((x) => !(x.target_id === a.target_id && x.user === user));
    return { ...st, votes: a.value === 0 ? others : [...others, { target_id: a.target_id, user, value: a.value, updated_at: stamp() }] };
  },
  send: (a) => api("PUT", `/api/votes/${enc(a.target_id)}`, { value: a.value }),
  usageNames: ["vote.set", "vote.clear"],
  usage: (a) => ({ name: a.value === 0 ? "vote.clear" : "vote.set" }),
  inverse: (a, before, { user }): Inverse | null => {
    const prev = before?.votes.find((v) => v.target_id === a.target_id && v.user === user)?.value ?? 0;
    return prev === a.value ? null : undoWith(voteWrite, { target_id: a.target_id, value: prev as 2 | 1 | -1 | 0 });
  },
});

// ---- comments ----
export const addCommentWrite = defineWrite<{ temp: Comment }, Comment>("comment.add", {
  apply: (st, a) => ({ ...st, comments: [...st.comments, a.temp] }),
  send: (a, key) => api<Comment>("POST", "/api/comments", { target_id: a.temp.target_id, body: a.temp.body }, writeHeaders(key)),
  settle: (st, a, row) => ({ ...st, comments: placeRow(st.comments, a.temp.id, row) }),
  creates: (a) => a.temp.id,
});
export const deleteCommentWrite = defineWrite<{ id: string }>("comment.delete", {
  apply: (st, a) => ({ ...st, comments: st.comments.filter((c) => c.id !== a.id) }),
  send: (a, key) => api("DELETE", `/api/comments/${enc(a.id)}`, undefined, writeHeaders(key)),
  goneIsDone: true,
  inverse: (a, before): Inverse | null => {
    const c = before?.comments.find((x) => x.id === a.id);
    return c ? undoWith(addCommentWrite, { temp: { ...c, id: tmpId(), created_at: stamp() } }) : null;
  },
});

// ---- ideas and change requests (backlog) ----
export const addBacklogWrite = defineWrite<{ input: NewBacklog; temp: BacklogItem }, BacklogItem>("backlog.add", {
  apply: (st, a) => ({ ...st, backlog: [a.temp, ...st.backlog] }),
  send: (a, key) => api<BacklogItem>("POST", "/api/backlog", a.input, writeHeaders(key)),
  settle: (st, a, row) => ({ ...st, backlog: placeRow(st.backlog, a.temp.id, row, "start") }),
  creates: (a) => a.temp.id,
  usageNames: ["idea.add"],
  usage: () => ({ name: "idea.add" }),
});
/** `back`: what a `reopen` puts on screen until the server's row arrives. It is never sent. */
type BacklogArgs = { id: string; patch: BacklogPatch; back?: Partial<BacklogItem> };
export const updateBacklogWrite: WriteKind<BacklogArgs, BacklogItem> = defineWrite<BacklogArgs, BacklogItem>("backlog.update", {
  // "Ask everyone" changes who a question is for and nothing else: its time stays, so answers already given still count while the write waits.
  apply: (st, a) => {
    const { question_at: _revision, seen: _seen, reopen, ...patch } = a.patch;
    if (reopen) return { ...st, backlog: st.backlog.map((x) => (x.id === a.id ? { ...x, ...a.back } : x)) };
    const audienceOnly = patch.question_for !== undefined && patch.status === undefined && patch.resolution_note === undefined;
    // A new note is this person's, not whoever wrote the last one: no name shows until the server's row says whose.
    const author = patch.resolution_note === undefined ? {} : { resolution_note_by_id: null };
    return { ...st, backlog: st.backlog.map((x) => (x.id === a.id ? { ...x, ...patch, ...author, ...(audienceOnly ? {} : { updated_at: stamp() }) } : x)) };
  },
  send: (a, key) => api<BacklogItem>("PATCH", `/api/backlog/${enc(a.id)}`, a.patch, writeHeaders(key)),
  usageNames: ["idea.update"],
  usage: (a) => ({ name: "idea.update", ...(a.patch.status ? { detail: a.patch.status } : {}) }),
  settle: (st, a, row) => ({ ...st, backlog: st.backlog.map((x) => (x.id === a.id ? row : x)) }),
  inverse: (a, before): Inverse | null => {
    const prev = before?.backlog.find((x) => x.id === a.id);
    if (!prev) return null;
    // A close by hand is undone by the Worker, from what it kept: it restores the note's author too, which a patch cannot name.
    const { seen, status, resolution_note } = a.patch;
    if (seen && (status === "done" || status === "declined")) {
      const back = { status: prev.status, resolution_note: prev.resolution_note, resolution_note_by_id: prev.resolution_note_by_id, updated_at: prev.updated_at };
      return undoWith(updateBacklogWrite, { id: a.id, patch: { reopen: true, seen: { status, resolution_note: resolution_note ?? seen.resolution_note } }, back });
    }
    const patch: { status?: BacklogStatus; resolution_note?: string } = {};
    if (a.patch.status !== undefined) patch.status = prev.status;
    if (a.patch.resolution_note !== undefined) patch.resolution_note = prev.resolution_note ?? "";
    // Sending a question on to everyone cannot be taken back.
    if (!Object.keys(patch).length) return null;
    return undoWith(updateBacklogWrite, { id: a.id, patch });
  },
});
export const deleteBacklogWrite = defineWrite<{ id: string }>("backlog.delete", {
  apply: (st, a) => ({ ...st, backlog: st.backlog.filter((x) => x.id !== a.id) }),
  send: (a, key) => api("DELETE", `/api/backlog/${enc(a.id)}`, undefined, writeHeaders(key)),
  usageNames: ["idea.delete"],
  usage: () => ({ name: "idea.delete" }),
  goneIsDone: true,
  inverse: (a, before): Inverse | null => {
    const b = before?.backlog.find((x) => x.id === a.id);
    if (!b) return null;
    const input: NewBacklog = { type: b.type, title: b.title, url: b.url ?? undefined, body: b.body ?? undefined, city: b.city ?? undefined, date: b.date ?? undefined, target_id: b.target_id ?? undefined };
    return undoWith(addBacklogWrite, { input, temp: { ...b, id: tmpId(), created_at: stamp(), updated_at: stamp(), status: "new" } });
  },
});

// ---- forwarded emails ----
/** A trip owner is done with an email no assistant will read (roadmap G.10). No Undo: the server drops the body. */
export const emailDoneWrite = defineWrite<{ id: string }>("email.done", {
  apply: (st, a) => ({ ...st, emails: st.emails?.map((e) => (e.id === a.id && !e.synced_at ? { ...e, synced_at: stamp(), finished_by_hand: 1 } : e)) }),
  send: (a, key) => api("POST", `/api/emails/${enc(a.id)}/done`, undefined, writeHeaders(key)),
});

// ---- approvals ----
type ApproveArgs = { changeset_id: string; decision: Approval["decision"]; note?: string; choice?: string };
const myApproval = (a: { changeset_id: string }, user: string) => (x: Approval) => x.changeset_id === a.changeset_id && x.user === user;
export const withdrawApprovalWrite = defineWrite<{ changeset_id: string }>("approval.withdraw", {
  apply: (st, a, { user }) => ({ ...st, approvals: st.approvals.filter((x) => !myApproval(a, user)(x)) }),
  send: (a, key) => api("DELETE", `/api/approvals/${enc(a.changeset_id)}`, undefined, writeHeaders(key)),
  // Undo of "Take back my answer" puts the answer back.
  inverse: (a, before, { user }): Inverse | null => {
    const prev = before?.approvals.find(myApproval(a, user));
    return prev ? undoWith(approveWrite, { changeset_id: a.changeset_id, decision: prev.decision, note: prev.note ?? undefined, choice: prev.choice ?? undefined }) : null;
  },
  goneIsDone: true,
});
export const approveWrite = defineWrite<ApproveArgs, Approval>("approval.set", {
  apply: (st, a, { user }) => ({
    ...st,
    approvals: upsert(st.approvals, myApproval(a, user), { changeset_id: a.changeset_id, user, decision: a.decision, choice: a.choice ?? null, note: a.note, created_at: stamp() }),
  }),
  send: (a) => api<Approval>("PUT", `/api/approvals/${enc(a.changeset_id)}`, { decision: a.decision, note: a.note, choice: a.choice }),
  usageNames: ["approval.set"],
  usage: (a) => ({ name: "approval.set", detail: a.decision }),
  settle: (st, a, r, { user }) => ({ ...st, approvals: upsert(st.approvals, myApproval(a, user), r) }),
  inverse: (a, before, { user }): Inverse | null => {
    const prev = before?.approvals.find(myApproval(a, user));
    return prev
      ? undoWith(approveWrite, { changeset_id: a.changeset_id, decision: prev.decision, note: prev.note ?? undefined, choice: prev.choice ?? undefined })
      : undoWith(withdrawApprovalWrite, { changeset_id: a.changeset_id });
  },
});

// ---- checklist ticks and Prepare ----
export const tickWrite = defineWrite<{ item_id: string; done: boolean }, ChecklistTick>("checklist.tick", {
  apply: (st, a, { user }) => ({
    ...st,
    checklist: upsert(st.checklist, (x) => x.item_id === a.item_id && x.user === user, { item_id: a.item_id, user, done: a.done, updated_at: stamp() }),
  }),
  send: (a) => api<ChecklistTick>("PUT", "/api/checklist", { item_id: a.item_id, done: a.done }),
  usageNames: ["prep.tick", "prep.untick"],
  usage: (a) => ({ name: a.done ? "prep.tick" : "prep.untick" }),
  settle: (st, a, r, { user }) => ({ ...st, checklist: upsert(st.checklist, (x) => x.item_id === a.item_id && x.user === user, r) }),
  inverse: (a, before, { user }): Inverse | null => {
    const prev = before?.checklist.find((x) => x.item_id === a.item_id && x.user === user)?.done ?? false;
    return prev === a.done ? null : undoWith(tickWrite, { item_id: a.item_id, done: prev });
  },
});

type OverrideArgs = { task_id: string; scope: PrepOverrideScope; state: PrepOverrideState | null };
const overrideMatch = (a: OverrideArgs, user: string) => (o: PrepOverride) => o.task_id === a.task_id && o.scope === a.scope && o.user === (a.scope === "me" ? user : "");
const applyOverride = (st: PeopleState, a: OverrideArgs, user: string): PeopleState => {
  const list = st.prep_overrides ?? [];
  if (a.state === null) return { ...st, prep_overrides: list.filter((o) => !overrideMatch(a, user)(o)) };
  return { ...st, prep_overrides: upsert(list, overrideMatch(a, user), { task_id: a.task_id, scope: a.scope, user: a.scope === "me" ? user : "", state: a.state, set_by: user, set_at: stamp() }) };
};
export const prepOverrideWrite = defineWrite<OverrideArgs, PrepOverride | { ok: true }>("prep.override", {
  apply: (st, a, { user }) => applyOverride(st, a, user),
  send: (a) => api<PrepOverride | { ok: true }>("PUT", "/api/prep/override", { task_id: a.task_id, scope: a.scope, state: a.state }),
  usageNames: ["prep.override"],
  usage: (a) => ({ name: "prep.override", detail: a.state ?? "clear" }),
  settle: (st, a, r, { user }) => ("task_id" in r ? { ...st, prep_overrides: upsert(st.prep_overrides ?? [], overrideMatch(a, user), r) } : applyOverride(st, a, user)),
  inverse: (a, before, { user }): Inverse | null => {
    const prev = (before?.prep_overrides ?? []).find(overrideMatch(a, user))?.state ?? null;
    return prev === a.state ? null : undoWith(prepOverrideWrite, { ...a, state: prev });
  },
});
export const addPrepTaskWrite = defineWrite<{ input: NewPrepCustom; temp: PrepCustom }, PrepCustom>("prep.add", {
  apply: (st, a) => ({ ...st, prep_custom: [...(st.prep_custom ?? []), a.temp] }),
  send: (a, key) => api<PrepCustom>("POST", "/api/prep/custom", a.input, writeHeaders(key)),
  settle: (st, a, row) => ({ ...st, prep_custom: placeRow(st.prep_custom ?? [], a.temp.id, row) }),
  creates: (a) => a.temp.id,
});
/** Who a group task added in the app is for: named travelers (account ids), or null for everyone. */
export const prepAudienceWrite = defineWrite<{ id: string; audience_ids: string[] | null }, PrepCustom>("prep.audience", {
  apply: (st, a) => ({ ...st, prep_custom: (st.prep_custom ?? []).map((x) => (x.id === a.id ? { ...x, audience_ids: a.audience_ids } : x)) }),
  send: (a, key) => api<PrepCustom>("PUT", `/api/prep/custom/${enc(a.id)}/audience`, { audience_ids: a.audience_ids }, writeHeaders(key)),
  settle: (st, a, row) => ({ ...st, prep_custom: (st.prep_custom ?? []).map((x) => (x.id === a.id ? row : x)) }),
  inverse: (a, before): Inverse | null => {
    const was = before?.prep_custom?.find((x) => x.id === a.id);
    return was ? undoWith(prepAudienceWrite, { id: a.id, audience_ids: was.audience_ids ?? null }) : null;
  },
});
export const removePrepTaskWrite = defineWrite<{ id: string }>("prep.remove", {
  apply: (st, a) => ({ ...st, prep_custom: (st.prep_custom ?? []).filter((x) => x.id !== a.id) }),
  send: (a, key) => api("DELETE", `/api/prep/custom/${enc(a.id)}`, undefined, writeHeaders(key)),
  goneIsDone: true,
});

// ---- Spend: "Did you pay for …?" prompts ----
type DismissArgs = { item_id: string; reason: SpendDismissReason | null };
const applyDismissal = (st: PeopleState, a: DismissArgs, user: string): PeopleState => {
  const list = st.spend_dismissals ?? [];
  const mine = (d: SpendDismissal) => d.item_id === a.item_id;
  if (a.reason === null) return { ...st, spend_dismissals: list.filter((d) => !mine(d)) };
  return { ...st, spend_dismissals: upsert(list, mine, { item_id: a.item_id, user, reason: a.reason, created_at: stamp() }) };
};
export const spendDismissalWrite = defineWrite<DismissArgs, SpendDismissal | { ok: true }>("spend.dismiss", {
  apply: (st, a, { user }) => applyDismissal(st, a, user),
  send: (a) => api<SpendDismissal | { ok: true }>("PUT", "/api/spend/prompts", { item_id: a.item_id, reason: a.reason }),
  usageNames: ["spend.dismiss"],
  usage: (a) => ({ name: "spend.dismiss", detail: a.reason ?? "clear" }),
  settle: (st, a, r, { user }) => ("item_id" in r ? { ...st, spend_dismissals: upsert(st.spend_dismissals ?? [], (d) => d.item_id === a.item_id, r) } : applyDismissal(st, a, user)),
  inverse: (a, before): Inverse | null => {
    const prev = (before?.spend_dismissals ?? []).find((d) => d.item_id === a.item_id)?.reason ?? null;
    return prev === a.reason ? null : undoWith(spendDismissalWrite, { item_id: a.item_id, reason: prev });
  },
});

// ---- the day: Went / Skip and the order of stops ----
type OutcomeArgs = { stop_key: string; outcome: StopOutcomeState | null };
const applyOutcome = (st: PeopleState, a: OutcomeArgs, user: string): PeopleState => {
  const list = st.stop_outcomes ?? [];
  const match = (o: StopOutcome) => o.stop_key === a.stop_key;
  if (a.outcome === null) return { ...st, stop_outcomes: list.filter((o) => !match(o)) };
  return { ...st, stop_outcomes: upsert(list, match, { stop_key: a.stop_key, outcome: a.outcome, set_by: user, set_at: stamp() }) };
};
export const stopOutcomeWrite = defineWrite<OutcomeArgs, StopOutcome | { ok: true }>("stop.outcome", {
  apply: (st, a, { user }) => applyOutcome(st, a, user),
  send: (a) => api<StopOutcome | { ok: true }>("PUT", "/api/stops/outcome", { stop_key: a.stop_key, outcome: a.outcome }),
  usageNames: ["stop.outcome"],
  usage: (a) => ({ name: "stop.outcome", detail: a.outcome ?? "clear" }),
  toastAbout: (a) => `stop:${a.stop_key}`,
  settle: (st, a, r, { user }) => ("stop_key" in r ? { ...st, stop_outcomes: upsert(st.stop_outcomes ?? [], (o) => o.stop_key === a.stop_key, r) } : applyOutcome(st, a, user)),
  inverse: (a, before): Inverse | null => {
    const prev = (before?.stop_outcomes ?? []).find((o) => o.stop_key === a.stop_key)?.outcome ?? null;
    return prev === a.outcome ? null : undoWith(stopOutcomeWrite, { stop_key: a.stop_key, outcome: prev });
  },
});

type OrderArgs = { date: string; order: string[] | null };
const applyOrder = (st: PeopleState, a: OrderArgs, user: string): PeopleState => {
  const list = st.stop_orders ?? [];
  const match = (o: StopOrder) => o.date === a.date;
  if (a.order === null) return { ...st, stop_orders: list.filter((o) => !match(o)) };
  return { ...st, stop_orders: upsert(list, match, { date: a.date, stop_keys: a.order, set_by: user, set_at: stamp(), applied_at: null }) };
};
export const stopOrderWrite = defineWrite<OrderArgs, StopOrder | { ok: true }>("stop.order", {
  apply: (st, a, { user }) => applyOrder(st, a, user),
  send: (a) => api<StopOrder | { ok: true }>("PUT", "/api/stops/order", { date: a.date, order: a.order }),
  usageNames: ["stop.reorder", "stop.reorder_reset"],
  usage: (a) => ({ name: a.order ? "stop.reorder" : "stop.reorder_reset" }),
  settle: (st, a, r, { user }) => ("date" in r ? { ...st, stop_orders: upsert(st.stop_orders ?? [], (o) => o.date === a.date, r) } : applyOrder(st, a, user)),
  inverse: (a, before): Inverse | null => {
    const prev = (before?.stop_orders ?? []).find((o) => o.date === a.date)?.stop_keys ?? null;
    return undoWith(stopOrderWrite, { date: a.date, order: prev });
  },
});

// ---- check-ins ("We're here", components/family/CheckInButton.tsx) ----
type CheckInArgs = { id: string; date: string; stop_key?: string | null; note?: string | null; travelers?: string[]; at: string };
const checkInRow = (a: CheckInArgs, user: string): CheckIn => ({ id: a.id, at: a.at, user, date: a.date, stop_key: a.stop_key ?? null, note: a.note ?? null, travelers: a.travelers ?? [user] });
export const checkInWrite = defineWrite<CheckInArgs, CheckIn>("checkin.add", {
  apply: (st, a, { user }) => ({ ...st, checkins: upsert(st.checkins ?? [], (x) => x.id === a.id, checkInRow(a, user)) }),
  send: (a, key) => api<CheckIn>("POST", "/api/checkins", { id: a.id, date: a.date, stop_key: a.stop_key ?? null, note: a.note ?? null, ...(a.travelers ? { travelers: a.travelers } : {}) }, writeHeaders(key)),
  settle: (st, _a, row) => ({ ...st, checkins: upsert(st.checkins ?? [], (x) => x.id === row.id, row) }),
  inverse: (a): Inverse | null => undoWith(deleteCheckInWrite, { id: a.id }),
});
export const deleteCheckInWrite = defineWrite<{ id: string }>("checkin.delete", {
  apply: (st, a) => ({ ...st, checkins: (st.checkins ?? []).filter((x) => x.id !== a.id) }),
  send: (a, key) => api("DELETE", `/api/checkins/${enc(a.id)}`, undefined, writeHeaders(key)),
  goneIsDone: true,
});

// ---- who is booking a to-book item (migration 0039) ----
type OwnerArgs = { item_id: string; owner: string | null };
const applyOwner = (st: PeopleState, a: OwnerArgs, user: string): PeopleState => {
  const list = st.item_owners ?? [];
  const match = (o: ItemOwner) => o.item_id === a.item_id;
  if (a.owner === null) return { ...st, item_owners: list.filter((o) => !match(o)) };
  return { ...st, item_owners: upsert(list, match, { item_id: a.item_id, owner: a.owner, set_by: user, set_at: stamp() }) };
};
export const itemOwnerWrite = defineWrite<OwnerArgs, ItemOwner | { ok: true }>("booking.owner", {
  apply: (st, a, { user }) => applyOwner(st, a, user),
  send: (a) => api<ItemOwner | { ok: true }>("PUT", "/api/bookings/owner", { item_id: a.item_id, owner: a.owner }),
  usageNames: ["booking.owner"],
  usage: (a) => ({ name: "booking.owner", detail: a.owner ? "set" : "clear" }),
  settle: (st, a, r, { user }) => ("item_id" in r ? { ...st, item_owners: upsert(st.item_owners ?? [], (o) => o.item_id === a.item_id, r) } : applyOwner(st, a, user)),
  inverse: (a, before): Inverse | null => {
    const prev = (before?.item_owners ?? []).find((o) => o.item_id === a.item_id)?.owner ?? null;
    return prev === a.owner ? null : undoWith(itemOwnerWrite, { item_id: a.item_id, owner: prev });
  },
});

// ---- Went that also tells family we're there (post-trip UX review U3/U4; added by the UI work) ----
// One write, one Undo: marking a stop of today Went also records a check-in at it, and Undo takes both back.
type WentArgs = { stop_key: string; checkin: CheckInArgs };
type WentUndoArgs = { stop_key: string; outcome: StopOutcomeState | null; checkin_id: string };
export const wentCheckInWrite = defineWrite<WentArgs, { ok: true }>("stop.went_checkin", {
  // Recorded as the same usage event as a plain Went, so the counts stay comparable (docs/development/write-usage-events.md).
  usageNames: ["stop.outcome"],
  usage: () => ({ name: "stop.outcome", detail: "done" }),
  toastAbout: (a) => `stop:${a.stop_key}`,
  apply: (st, a, ctx) => checkInWrite.def.apply(applyOutcome(st, { stop_key: a.stop_key, outcome: "done" }, ctx.user), a.checkin, ctx),
  // Both requests are safe to repeat: a set-to-value PUT, and a POST with the entry's idempotency key. A key names one request
  // (docs/development/architecture.md §6): the outcome's PUT is not an operation and is sent with no key, so the entry's key is the check-in's alone.
  send: async (a, key) => {
    await stopOutcomeWrite.def.send({ stop_key: a.stop_key, outcome: "done" }, key);
    await checkInWrite.def.send(a.checkin, key);
    return { ok: true };
  },
  inverse: (a, before): Inverse | null => {
    const prev = (before?.stop_outcomes ?? []).find((o) => o.stop_key === a.stop_key)?.outcome ?? null;
    return undoWith(wentCheckInUndoWrite, { stop_key: a.stop_key, outcome: prev, checkin_id: a.checkin.id });
  },
});
export const wentCheckInUndoWrite = defineWrite<WentUndoArgs, { ok: true }>("stop.went_checkin.undo", {
  usageNames: ["stop.outcome"],
  usage: () => ({ name: "stop.outcome", detail: "undo" }),
  apply: (st, a, { user }) => {
    const s = applyOutcome(st, { stop_key: a.stop_key, outcome: a.outcome }, user);
    return { ...s, checkins: (s.checkins ?? []).filter((x) => x.id !== a.checkin_id) };
  },
  // As above: the outcome's PUT carries no key; the entry's key is the check-in delete's alone.
  send: async (a, key) => {
    await stopOutcomeWrite.def.send({ stop_key: a.stop_key, outcome: a.outcome }, key);
    await api("DELETE", `/api/checkins/${enc(a.checkin_id)}`, undefined, writeHeaders(key));
    return { ok: true };
  },
  // The check-in already gone (deleted elsewhere) is fine: the outcome was set first.
  goneIsDone: true,
  toastAbout: (a) => `stop:${a.stop_key}`,
  // Went, taken back by mistake: marked again, and family told again. Only for my own check-in: sent again it is about whoever sends it,
  // so for someone else's there is no Undo, and the stop's check marks it again.
  inverse: (a, before, { user }): Inverse | null => {
    const was = before?.checkins?.find((c) => c.id === a.checkin_id);
    const went = before?.stop_outcomes?.some((o) => o.stop_key === a.stop_key && o.outcome === "done");
    return was && went && was.user === user ? undoWith(wentCheckInWrite, { stop_key: a.stop_key, checkin: { id: was.id, date: was.date, stop_key: was.stop_key, note: was.note, at: was.at } }) : null;
  },
});
