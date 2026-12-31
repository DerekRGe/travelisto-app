/**
 * Who a to-book item is meant to cover (issue #76, migration 0095, BookingParty in src/shared/api.ts). The app assumes everyone the item
 * is for (a leg's own travelers, else everyone); a traveler may save the people actually going before it is booked, and reset it. One row
 * per item for the whole group. Travelers only: userAuth refuses family members, and every id must be a traveler on THIS trip's roster.
 *
 * The one resolver of the expected party is `expectedParty` (src/shared/booked.ts): the app's Bookings page and report form use it, and so
 * does triage here, where a forwarded confirmation is checked against it (`settleEmailCoverage`).
 */
import { type Read, readOne } from "./reads";
import { z } from "zod";
import type { BookingParty } from "../src/shared/api";
import { expectedParty } from "../src/shared/booked";
import { asBookingList } from "../src/shared/plan/people";
import type { BookingInput } from "./bookings";
import { loadTargetCatalog, requireKnownTarget } from "./catalog";
import { all, now } from "./db";
import type { App, Ctx } from "./env";
import { err, parse, targetId } from "./http";
import { EVERYONE, resolvePeople, storedPeople, travelerIds } from "./people";
import { tripData } from "./trip-context";

/** `traveler_ids`: account ids of travelers on this trip, at least one; null puts the item back to the default (everyone it is for). */
const partyBody = z.object({ item_id: targetId, traveler_ids: z.array(z.string().trim().min(1).max(100)).min(1).max(40).nullable() }).strict();

const rowOut = (r: { item_id: string; traveler_ids: string; set_by_id: string; set_at: string }): BookingParty => ({ ...r, traveler_ids: storedPeople(r.traveler_ids) });

/** Every saved party, oldest first. */
export const partyRead = (db: D1Database): Read<{ booking_parties: BookingParty[] }> => ({
  stmts: [db.prepare("SELECT item_id,traveler_ids,set_by_id,set_at FROM booking_parties ORDER BY set_at ASC")],
  out: ([rows]) => ({ booking_parties: (rows as unknown as Parameters<typeof rowOut>[0][]).map(rowOut) }),
});
export const partyRows = async (db: D1Database): Promise<BookingParty[]> => (await readOne(db, partyRead(db))).booking_parties;

/** The saved party's current travelers, in roster order. An empty result falls back to the item's default. */
export function activeSavedParty(intended: readonly string[], everyone: readonly string[]): string[] {
  return everyone.filter((id) => intended.includes(id));
}

/** Who a booking for `itemId` is expected to cover now, and whether that is a party a traveler saved (else the default). */
export async function expectedPartyFor(c: Ctx, itemId: string): Promise<{ party: string[]; saved: boolean }> {
  const everyone = travelerIds();
  const row = await tripData().prepare("SELECT traveler_ids FROM booking_parties WHERE item_id=?").bind(itemId).first<{ traveler_ids: string }>();
  const saved = activeSavedParty(storedPeople(row?.traveler_ids), everyone);
  if (saved.length) return { party: saved, saved: true };
  // A leg's travelers are ids in the plan (src/shared/plan/people.ts), listed the way a booking lists them.
  const l = (await loadTargetCatalog(c.env, c.req.url)).legs.get(itemId);
  const leg = l && { travelers: l.travelers ? asBookingList(l.travelers) : l.travelers };
  return { party: expectedParty(leg, everyone), saved: false };
}

/**
 * A booking triage makes from a forwarded confirmation, checked against the item's expected party (issue #76):
 * - it names who it covers: kept as it is (a `ticket_count` must match how many it names);
 * - it names nobody (or "all"): it covers the whole expected party, so a `ticket_count` that is not that party's size is refused: a count
 *   alone never says WHICH people, and the shortfall must stay open rather than be pinned on anyone;
 * - a saved party is written onto the booking as its ids, so changing the party later does not change who this booking covered.
 * Returns the booking to store, or the reason it is refused.
 */
export async function settleEmailCoverage(c: Ctx, d: BookingInput, ticketCount?: number): Promise<{ booking: BookingInput } | { error: string }> {
  const travelers = resolvePeople(d.traveler_ids ?? d.travelers);
  if (travelers.includes(EVERYONE) && travelers.length > 1) return { error: 'Use "all" by itself or list the travelers by name or ID' };
  if (travelers.length && travelers[0] !== EVERYONE) {
    if (ticketCount !== undefined && ticketCount !== travelers.length) return { error: `ticket_count is ${ticketCount} but travelers names ${travelers.length}: name exactly who each ticket is for` };
    return { booking: d };
  }
  const { party, saved } = await expectedPartyFor(c, d.target_id);
  if (ticketCount !== undefined && ticketCount !== party.length)
    return { error: `${ticketCount} ticket(s) for a party of ${party.length}, and travelers names nobody: name who each ticket is for from the confirmation, or ack the email without a booking and say in its result who is still to book` };
  return { booking: saved ? { ...d, travelers: undefined, traveler_ids: party } : d };
}

export function registerBookingPartyRoutes(app: App) {
  app.put("/bookings/party", async (c) => {
    const [d, bad] = await parse(c, partyBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.item_id, "items");
    if (unknown) return unknown;
    if (d.traveler_ids === null) {
      await tripData().prepare("DELETE FROM booking_parties WHERE item_id=?").bind(d.item_id).run();
      return c.json({ ok: true });
    }
    // Ids only, and only this trip's travelers: a name, a follower, or someone from another trip is refused.
    const travelers = travelerIds() as string[];
    const ids = [...new Set(d.traveler_ids)];
    if (ids.some((id) => !travelers.includes(id))) return err(c, 400, "traveler_ids must be account ids of this trip's travelers");
    const stored = { item_id: d.item_id, traveler_ids: JSON.stringify(travelers.filter((id) => ids.includes(id))), set_by_id: c.get("userId"), set_at: now() };
    await tripData()
      .prepare(
        `INSERT INTO booking_parties (item_id,traveler_ids,set_by_id,set_at) VALUES (?,?,?,?)
         ON CONFLICT(item_id) DO UPDATE SET traveler_ids=excluded.traveler_ids, set_by_id=excluded.set_by_id, set_at=excluded.set_at`,
      )
      .bind(stored.item_id, stored.traveler_ids, stored.set_by_id, stored.set_at)
      .run();
    return c.json(rowOut(stored));
  });
}
