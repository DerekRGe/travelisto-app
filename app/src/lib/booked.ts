/**
 * Bookings live only in D1 (docs/architecture-review.md, phase 1): the repo's CSVs stop at `chosen`.
 * An item counts as booked when someone has reported a real booking for it in the app, and this
 * overlay puts that status on the content bundle, so every page agrees on what's booked.
 *
 * Some items are booked one person at a time (each traveler buys their own flight). A booking can
 * name who it covers (`travelers`); a transport leg for several people is only booked once every
 * one of them is covered. A booking that names nobody covers everyone the item is for.
 */
import type { BookingReport } from "@/shared/api";
import { earlierDeadline, type CancelFields } from "@/shared/deadline";
import type { ContentBundle, TransportLeg } from "@/shared/schema";

export { expectedParty, isActiveReport, isRealReport, itemTravelers, partiesOf, reportTravelers, stillToBook, type Parties } from "@/shared/booked";
import { fullyBookedIds as sharedFullyBookedIds, isRealReport, type Parties, partlyBooked as sharedPartlyBooked, reportTravelers } from "@/shared/booked";
import { rosterTokens } from "./roster";
import { isMe, type Who } from "./identity";

/** Items some, but not all, of their expected party have booked; "everyone" is the roster's account ids unless given. `parties`: who travelers said items are for. */
export const partlyBooked = (content: Parameters<typeof sharedPartlyBooked>[0], reports: Parameters<typeof sharedPartlyBooked>[1], everyone: readonly string[] = rosterTokens(), parties?: Parties) => sharedPartlyBooked(content, reports, everyone, parties);
export const fullyBookedIds = (content: Parameters<typeof sharedFullyBookedIds>[0], reports: Parameters<typeof sharedFullyBookedIds>[1], everyone: readonly string[] = rosterTokens(), parties?: Parties) => sharedFullyBookedIds(content, reports, everyone, parties);

const BOOKABLE = ["hotels", "restaurants", "experiences", "transport"] as const;

const names = (s: string) => s.split(/\s*,\s*/).map((n) => n.trim()).filter(Boolean);
const key = (n: string) => n.trim().toLowerCase();

/**
 * Who may correct or cancel a booking (the worker checks the same): whoever reported it, whoever paid
 * for it, or anyone it names. One that names nobody (or "all") may be changed by any traveler.
 */
export function mayChangeBooking(r: BookingReport, who: Who | string | null | undefined): boolean {
  const me: Who | null = typeof who === "string" ? { name: who } : (who ?? null);
  if (!me || (!me.id && !me.name)) return false;
  // Ids when the report carries them (a rename, or someone else with the old name, changes nothing); names only for a report cached before ids.
  if (isMe(me, r.user_id, r.user) || (r.paid_by && isMe(me, r.paid_by_id, r.paid_by))) return true;
  if (r.traveler_ids?.length && me.id) return r.traveler_ids.includes("all") || r.traveler_ids.includes(me.id);
  const s = r.travelers?.trim();
  return !s || key(s) === "all" || (!!me.name && names(s).some((n) => key(n) === key(me.name!)));
}

/**
 * The item a leg's booking is made on: a drive in a hire car has none of its own (`part_of` names the hire).
 *
 *   bookingIdOf({ id: "tr-chc-sintra", part_of: "tr-car-chc" })  // "tr-car-chc"
 */
export const bookingIdOf = (leg: Pick<TransportLeg, "id" | "part_of">): string => leg.part_of || leg.id;

/** The legs that ride on one booking (the drives of a car hire), in trip order. Rejected ones are left out. */
export function partsOf(content: Pick<ContentBundle, "transport"> | undefined, id: string): TransportLeg[] {
  return (content?.transport ?? [])
    .filter((l) => l.part_of === id && l.status !== "rejected")
    .sort((a, z) => a.date.localeCompare(z.date) || (a.depart_time ?? "99").localeCompare(z.depart_time ?? "99"));
}

/** The content bundle with `status: "booked"` on every item that's fully booked (rejected items stay rejected). */
export function withBookings(content: ContentBundle | undefined, reports: BookingReport[] | undefined, parties?: Parties): ContentBundle | undefined {
  if (!content || !reports?.length) return content;
  const booked = fullyBookedIds(content, reports, undefined, parties);
  if (!booked.size) return content;
  const out: ContentBundle = { ...content };
  for (const group of BOOKABLE) {
    const rows = content[group] as { id: string; status: string }[];
    if (!rows.some((r) => booked.has(r.id) && r.status !== "rejected")) continue;
    (out as unknown as Record<string, unknown>)[group] = rows.map((r) =>
      booked.has(r.id) && r.status !== "rejected" && r.status !== "confirmed" ? { ...r, status: "booked" } : r,
    );
  }
  return out;
}

/** One ticket: the real bookings that share a confirmation number, and who they cover. */
export interface TicketGroup {
  key: string;
  ref?: string;
  provider?: string;
  /** who the ticket is for (account ids), in trip order */
  travelers: string[];
  /** cash paid, summed per currency (a return ticket's cost sits on its first leg) */
  costs: { amount: number; currency: string }[];
  /** earliest free-cancellation date, and the terms in words */
  cancelBy?: string;
  /** that earliest deadline with its exact time and zone when known (shared/deadline.ts) */
  cancel?: CancelFields;
  cancelPolicy?: string;
  reports: BookingReport[];
}

/**
 * An item's real bookings grouped by confirmation number, so each person's ticket shows its own ref:
 *
 *   ticketsFor(reports, [blairId, caseyId])   // people are account ids, shown by name where displayed
 *   // [{ ref: "EV3IU3", travelers: [caseyId], … }, { ref: "EV7LZV", travelers: [blairId], … }]
 *
 * A booking with no number is a ticket of its own.
 */
export function ticketsFor(reports: readonly BookingReport[], forWhom: readonly string[], order: readonly string[] = forWhom): TicketGroup[] {
  const groups = new Map<string, TicketGroup>();
  for (const r of reports.filter(isRealReport)) {
    const ref = r.confirmation_ref?.trim();
    const k = ref ? `ref:${ref.toUpperCase()}` : `id:${r.id}`;
    const g = groups.get(k) ?? { key: k, ref, travelers: [], costs: [], reports: [] };
    g.reports.push(r);
    g.provider ??= r.provider?.trim() || undefined;
    for (const n of reportTravelers(r, forWhom)) if (!g.travelers.includes(n)) g.travelers.push(n);
    if (r.cost != null) {
      const cur = r.currency ?? "";
      const c = g.costs.find((x) => x.currency === cur);
      if (c) c.amount += r.cost;
      else g.costs.push({ amount: r.cost, currency: cur });
    }
    if (r.cancel_by) {
      g.cancel = earlierDeadline<CancelFields>(g.cancel, { cancel_by: r.cancel_by, cancel_at: r.cancel_at, cancel_tz: r.cancel_tz });
      g.cancelBy = g.cancel?.cancel_by ?? undefined;
    }
    g.cancelPolicy ??= r.cancel_policy?.trim() || undefined;
    groups.set(k, g);
  }
  const rank = (n: string) => {
    const i = order.indexOf(n);
    return i === -1 ? order.length : i;
  };
  const out = [...groups.values()];
  for (const g of out) g.travelers.sort((a, z) => rank(a) - rank(z));
  return out.sort((a, z) => rank(a.travelers[0] ?? "") - rank(z.travelers[0] ?? ""));
}
