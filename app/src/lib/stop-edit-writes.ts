/**
 * Queued writes for today's and tomorrow's stop edits (C1; src/shared/stop-edits.ts, worker/stop-edits.ts).
 * Shown on the phone at once, kept offline, sent in order. Undo of an edit reverts it; Undo of that restores it.
 * Imported by people-actions.ts so the kinds are registered before any waiting write is shown again. Never rename a kind.
 */
import type { PeopleState } from "@/shared/api";
import type { StopEdit } from "@/shared/stop-edits";
import { api } from "./people-api";
import { defineWrite, type Inverse, undoWith, writeHeaders } from "./write-queue";

const enc = encodeURIComponent;
const stamp = () => new Date().toISOString();
const without = (st: PeopleState, id: string): PeopleState => ({ ...st, stop_edits: (st.stop_edits ?? []).filter((e) => e.id !== id) });
const withRow = (st: PeopleState, row: StopEdit): PeopleState => ({ ...without(st, row.id), stop_edits: [...without(st, row.id).stop_edits!, row] });

/** What the phone sends: everything but who and when, which the server fills in. */
export type NewStopEdit = Omit<StopEdit, "set_by" | "set_at" | "reverted_at" | "reverted_by" | "applied_at">;
/** Empty fields stay home, except a retime's `end_time: ""`, which takes the stop's end away. */
const body = (e: NewStopEdit) => Object.fromEntries(Object.entries(e).filter(([k, v]) => v !== null && v !== undefined && (v !== "" || (k === "end_time" && e.action === "retime"))));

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
