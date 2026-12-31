/**
 * Queued writes for today's and tomorrow's stop edits (C1; src/shared/stop-edits.ts, worker/stop-edits.ts).
 * Shown on the phone at once, kept offline, sent in order. Undo of an edit reverts it; Undo of that restores it.
 * Imported by people-actions.ts so the kinds are registered before any waiting write is shown again. Never rename a kind.
 */
import type { PeopleState } from "@/shared/api";
import { addedStopKey, type StopEdit } from "@/shared/stop-edits";
import type { StopOutcomeState } from "@/shared/stops";
import { api } from "./people-api";
import { defineWrite, type Inverse, undoWith, writeHeaders } from "./write-queue";

const enc = encodeURIComponent;
let stamped = 0;
/** Now, and never the same moment twice: two marks with one time are one answer (components/itinerary/instead.tsx), and several waiting changes are replayed within a millisecond. */
const stamp = () => {
  stamped = Math.max(Date.now(), stamped + 1);
  return new Date(stamped).toISOString();
};
const without = (st: PeopleState, id: string): PeopleState => ({ ...st, stop_edits: (st.stop_edits ?? []).filter((e) => e.id !== id) });
const withRow = (st: PeopleState, row: StopEdit): PeopleState => ({ ...without(st, row.id), stop_edits: [...without(st, row.id).stop_edits!, row] });

/** What the phone sends: everything but who and when, which the server fills in. */
export type NewStopEdit = Omit<StopEdit, "set_by" | "set_at" | "reverted_at" | "reverted_by" | "applied_at">;
/**
 * Empty fields of an add stay home; in any other change an empty field takes what the stop had away. People go as account ids when they are
 * known (two may share a name).
 */
const body = ({ stop_group_ids: ids, ...e }: NewStopEdit) => Object.fromEntries(Object.entries({ ...e, ...(ids?.length ? { stop_group: ids.join("+") } : {}) }).filter(([, v]) => v !== null && v !== undefined && (v !== "" || e.action !== "add")));

export const stopEditWrite = defineWrite<{ edit: NewStopEdit }, StopEdit>("stop.edit", {
  apply: (st, a, { user }) => withRow(st, { ...a.edit, set_by: user, set_at: stamp() }),
  send: (a, key) => api<StopEdit>("POST", "/api/stops/edits", body(a.edit), writeHeaders(key)),
  entity: (a) => a.edit.id,
  usageNames: ["stop.edit"],
  usage: (a) => ({ name: "stop.edit", detail: a.edit.action }),
  settle: (st, _a, row) => withRow(st, row),
  inverse: (a): Inverse | null => undoWith(stopEditRevertWrite, { id: a.edit.id }),
});

export const stopEditRevertWrite = defineWrite<{ id: string }, StopEdit>("stop.edit.revert", {
  apply: (st, a) => without(st, a.id),
  send: (a, key) => api<StopEdit>("POST", `/api/stops/edits/${enc(a.id)}/revert`, undefined, writeHeaders(key)),
  entity: (a) => a.id,
  settle: (st, a) => without(st, a.id),
  inverse: (a, before): Inverse | null => {
    const row = before?.stop_edits?.find((e) => e.id === a.id);
    return row ? undoWith(stopEditRestoreWrite, { edit: row }) : null;
  },
});

export const stopEditRestoreWrite = defineWrite<{ edit: StopEdit }, StopEdit>("stop.edit.restore", {
  apply: (st, a) => withRow(st, { ...a.edit, reverted_at: undefined, reverted_by: undefined }),
  send: (a, key) => api<StopEdit>("POST", `/api/stops/edits/${enc(a.edit.id)}/restore`, undefined, writeHeaders(key)),
  entity: (a) => a.edit.id,
  settle: (st, _a, row) => (row.reverted_at ? without(st, row.id) : withRow(st, row)),
  inverse: (a): Inverse | null => undoWith(stopEditRevertWrite, { id: a.edit.id }),
});

/** Went / Skipped (or no mark) on a stop, as part of a change. */
export interface StopMarkChange {
  stop_key: string;
  outcome: StopOutcomeState | null;
}
/** What one Save, one Undo or one "we went there instead" changes on a day: stored whole or not at all, and taken back by one Undo. */
export interface DayChange {
  edits?: NewStopEdit[];
  /** Earlier changes to take back, and undone ones to put back, as they were. */
  undo?: string[];
  redo?: StopEdit[];
  marks?: StopMarkChange[];
}
/** One change, one time: that is how a stop and the place gone to instead of it are known as one answer (components/itinerary/instead.tsx). */
const withMarks = (st: PeopleState, marks: readonly (StopMarkChange & { set_at?: string })[], user: string): PeopleState => {
  if (!marks.length) return st;
  const at = stamp();
  const named = new Set(marks.map((m) => m.stop_key));
  return { ...st, stop_outcomes: [...(st.stop_outcomes ?? []).filter((o) => !named.has(o.stop_key)), ...marks.flatMap((m) => (m.outcome ? [{ stop_key: m.stop_key, outcome: m.outcome, set_by: user, set_at: m.set_at ?? at }] : []))] };
};

export const dayChangeWrite = defineWrite<DayChange, { edits: StopEdit[]; marks: (StopMarkChange & { set_at?: string })[] }>("day.change", {
  apply: (st, a, { user }) => {
    let s = st;
    for (const id of a.undo ?? []) s = without(s, id);
    for (const e of a.redo ?? []) s = withRow(s, { ...e, reverted_at: undefined, reverted_by: undefined });
    for (const e of a.edits ?? []) s = withRow(s, { ...e, set_by: user, set_at: stamp() });
    return withMarks(s, a.marks ?? [], user);
  },
  send: (a, key) => api("POST", "/api/stops/changes", { edits: (a.edits || []).map(body), undo: a.undo ?? [], redo: (a.redo || []).map((e) => e.id), marks: a.marks ?? [] }, writeHeaders(key)),
  // The stop (or the day's own words): a later change of the same one waits behind this one when it is set aside.
  entity: (a) => {
    const e = a.edits?.[0];
    return e ? (e.action === "add" ? addedStopKey(e) : (e.stop_key ?? `${e.date}:${e.action}`)) : (a.undo?.[0] ?? a.redo?.[0]?.id ?? a.marks?.[0]?.stop_key);
  },
  // "Didn't go" and its answer are about the stop that was marked, like the plain mark (lib/people-writes.ts).
  toastAbout: (a) => (a.marks?.[0] ? `stop:${a.marks[0].stop_key}` : undefined),
  usageNames: ["day.change"],
  usage: (a) => ({ name: "day.change", detail: a.edits?.length ? (a.marks?.length ? "instead" : "edit") : a.undo?.length ? "undo" : "put-back" }),
  settle: (st, a, r, { user }) => withMarks(r.edits.reduce((s, row) => (row.reverted_at ? without(s, row.id) : withRow(s, row)), st), r.marks ?? a.marks ?? [], user),
  inverse: (a, before): Inverse | null => {
    const rows = (a.undo ?? []).flatMap((id) => before?.stop_edits?.find((e) => e.id === id) ?? []);
    // A change it cannot put back as it was (it is not on this phone) gets no Undo.
    if (rows.length !== (a.undo?.length ?? 0)) return null;
    const was = (key: string) => before?.stop_outcomes?.find((o) => o.stop_key === key)?.outcome ?? null;
    return undoWith(dayChangeWrite, { undo: [...(a.edits ?? []), ...(a.redo ?? [])].map((e) => e.id), redo: rows, marks: (a.marks ?? []).map((m) => ({ stop_key: m.stop_key, outcome: was(m.stop_key) })) });
  },
});
