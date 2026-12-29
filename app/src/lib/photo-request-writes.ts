/**
 * Queued writes for "Request a new photo" (src/shared/photo-requests.ts, worker/photo-requests.ts).
 * Shown on the phone at once, kept offline, sent in order. A retry carries the entry's idempotency key, so one request is made once.
 * Imported by people-actions.ts so the kinds are registered before a waiting write is shown again. Never rename a kind.
 */
import type { PeopleState } from "@/shared/api";
import type { NewPhotoRequest, PhotoRequest } from "@/shared/photo-requests";
import { api } from "./people-api";
import { placeRow, tmpId } from "./people-writes";
import { defineWrite, writeHeaders } from "./write-queue";

const enc = encodeURIComponent;
const list = (st: PeopleState) => st.photo_requests ?? [];
const withRows = (st: PeopleState, rows: PhotoRequest[]): PeopleState => ({ ...st, photo_requests: rows });

/** The request shown before the server has made it, with a temporary id. */
export const tempPhotoRequest = (input: NewPhotoRequest, who: { id: string; name: string }): PhotoRequest => ({
  id: tmpId(),
  item_id: input.item_id,
  status: "open",
  ...(input.file ? { file: input.file } : {}),
  reason: input.reason ?? "",
  requested_by: who.id,
  requested_by_name: who.name,
  created_at: new Date().toISOString(),
});

/** Someone else may have asked first: the server then answers with their request, which takes the temporary one's place. */
export const requestPhotoWrite = defineWrite<{ input: NewPhotoRequest; temp: PhotoRequest }, PhotoRequest>("photo.request", {
  apply: (st, a) => withRows(st, [...list(st), a.temp]),
  send: (a, key) => api<PhotoRequest>("POST", "/api/photo-requests", a.input, writeHeaders(key)),
  settle: (st, a, row) =>
    withRows(
      st,
      placeRow(
        list(st).filter((r) => r.id !== row.id),
        a.temp.id,
        row,
      ),
    ),
  creates: (a) => a.temp.id,
  entity: (a) => a.temp.id,
});

export const cancelPhotoRequestWrite = defineWrite<{ id: string }>("photo.request.cancel", {
  apply: (st, a) => withRows(st, list(st).filter((r) => r.id !== a.id)),
  send: (a, key) => api("DELETE", `/api/photo-requests/${enc(a.id)}`, undefined, writeHeaders(key)),
  entity: (a) => a.id,
  goneIsDone: true,
});
