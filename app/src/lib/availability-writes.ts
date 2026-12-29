/**
 * Queued writes for a traveler's unavailable hours (issue 73; src/shared/availability.ts, worker/availability.ts).
 * Shown on the phone at once, kept offline, sent in order. A retry carries the entry's idempotency key, so one block is made once.
 * Imported by people-actions.ts so the kinds are registered before a waiting write is shown again. Never rename a kind.
 */
import type { PeopleState } from "@/shared/api";
import type { Availability, NewAvailability } from "@/shared/availability";
import { api } from "./people-api";
import { placeRow, tmpId } from "./people-writes";
import { defineWrite, type Inverse, undoWith, writeHeaders } from "./write-queue";

const enc = encodeURIComponent;
const stamp = () => new Date().toISOString();
const list = (st: PeopleState) => st.availability ?? [];
const withRows = (st: PeopleState, rows: Availability[]): PeopleState => ({ ...st, availability: rows });

/**
 * The row shown before the server has made it, with a temporary id: whose hours (`who`), and who entered them when that is someone
 * else (an owner entering them for a traveler).
 */
export const tempBlock = (input: NewAvailability, who: { id: string; name: string }, by?: { id: string; name: string }): Availability => ({
  id: tmpId(),
  user_id: who.id,
  user: who.name,
  date: input.date,
  start: input.start,
  end: input.end,
  reason: input.reason,
  ...(by && by.id !== who.id ? { entered_by: by.id, entered_by_name: by.name } : {}),
  created_at: stamp(),
  updated_at: stamp(),
});

export const addAvailabilityWrite = defineWrite<{ input: NewAvailability; temp: Availability }, Availability>("availability.add", {
  apply: (st, a) => withRows(st, [...list(st), a.temp]),
  send: (a, key) => api<Availability>("POST", "/api/availability", a.input, writeHeaders(key)),
  settle: (st, a, row) => withRows(st, placeRow(list(st), a.temp.id, row)),
  creates: (a) => a.temp.id,
  entity: (a) => a.temp.id,
});

type Patch = Partial<NewAvailability>;
export const updateAvailabilityWrite = defineWrite<{ id: string; patch: Patch }, Availability>("availability.update", {
  apply: (st, a) =>
    withRows(
      st,
      list(st).map((b) => (b.id === a.id ? { ...b, ...a.patch, updated_at: stamp() } : b)),
    ),
  send: (a, key) => api<Availability>("PATCH", `/api/availability/${enc(a.id)}`, a.patch, writeHeaders(key)),
  settle: (st, a, row) => withRows(st, list(st).map((b) => (b.id === a.id ? row : b))),
  entity: (a) => a.id,
  inverse: (a, before): Inverse | null => {
    const prev = before?.availability?.find((b) => b.id === a.id);
    if (!prev) return null;
    const back: Patch = {};
    for (const k of Object.keys(a.patch) as (keyof Patch)[]) back[k] = prev[k];
    return undoWith(updateAvailabilityWrite, { id: a.id, patch: back });
  },
});

export const deleteAvailabilityWrite = defineWrite<{ id: string }>("availability.delete", {
  apply: (st, a) => withRows(st, list(st).filter((b) => b.id !== a.id)),
  send: (a, key) => api("DELETE", `/api/availability/${enc(a.id)}`, undefined, writeHeaders(key)),
  entity: (a) => a.id,
  goneIsDone: true,
  inverse: (a, before): Inverse | null => {
    const b = before?.availability?.find((x) => x.id === a.id);
    if (!b) return null;
    const { date, start, end, reason, user_id } = b;
    return undoWith(addAvailabilityWrite, { input: { date, start, end, reason, user_id }, temp: { ...b, id: tmpId(), created_at: stamp(), updated_at: stamp() } });
  },
});
