/**
 * Who a to-book item is meant to cover (issue #76; worker/booking-parties.ts): a queued write, with Undo. `traveler_ids` are account ids;
 * null resets the item to the default (everyone it is for). Registered with the other in-trip writes by src/lib/people-writes.ts.
 *
 *   await people.write(bookingPartyWrite, { item_id, traveler_ids: [blairId, caseyId] }, { toast })
 */
import type { BookingParty, PeopleState } from "@/shared/api";
import { api } from "./people-api";
import { defineWrite, type Inverse, undoWith } from "./write-queue";

type PartyArgs = { item_id: string; traveler_ids: string[] | null };

const applyParty = (st: PeopleState, a: PartyArgs, by: string): PeopleState => {
  const others = (st.booking_parties ?? []).filter((p) => p.item_id !== a.item_id);
  if (a.traveler_ids === null) return { ...st, booking_parties: others };
  const row: BookingParty = { item_id: a.item_id, traveler_ids: a.traveler_ids, set_by_id: by, set_at: new Date().toISOString() };
  return { ...st, booking_parties: [...others, row] };
};

export const bookingPartyWrite = defineWrite<PartyArgs, BookingParty | { ok: true }>("booking.party", {
  apply: (st, a, { user }) => applyParty(st, a, st.me?.id ?? user),
  send: (a) => api<BookingParty | { ok: true }>("PUT", "/api/bookings/party", { item_id: a.item_id, traveler_ids: a.traveler_ids }),
  usageNames: ["booking.party"],
  usage: (a) => ({ name: "booking.party", detail: a.traveler_ids ? "set" : "reset" }),
  settle: (st, a, r, ctx) => ("item_id" in r ? { ...st, booking_parties: [...(st.booking_parties ?? []).filter((p) => p.item_id !== a.item_id), r] } : applyParty(st, a, st.me?.id ?? ctx.user)),
  entity: (a) => `party:${a.item_id}`,
  inverse: (a, before): Inverse | null => {
    const prev = (before?.booking_parties ?? []).find((p) => p.item_id === a.item_id)?.traveler_ids ?? null;
    return undoWith(bookingPartyWrite, { item_id: a.item_id, traveler_ids: prev });
  },
});
