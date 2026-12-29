import type { BookingReport } from "@/shared/api";
import type { ContentBundle, TransportLeg } from "@/shared/schema";
import { buildIndex, type IndexedItem } from "@/lib/items";

export interface BookedRow {
  entry?: IndexedItem;
  targetId: string;
  when?: string;
  ref?: string;
  provider?: string;
  /** One per confirmation number: each traveler's own ticket on a leg booked one person at a time */
  tickets: TicketGroup[];
  /** Earliest free-cancellation date across this item's bookings */
  cancelBy?: string;
  /** That deadline with its exact time and zone when known */
  cancel?: CancelFields;
  cancelPolicy?: string;
  reports: BookingReport[];
  /** The legs that ride on this booking (the drives of a car hire), in trip order. */
  parts?: TransportLeg[];
}

import { expectedParty, isRealReport, partsOf, ticketsFor, type Parties, type TicketGroup } from "@/lib/booked";
import { cancelDeadline, earlierDeadline, tripDayEnd, type CancelFields } from "@/shared/deadline";
import { rosterTokens } from "@/lib/roster";

export { isRealReport };

const anyItem = (e: IndexedItem) => e.item as unknown as Record<string, string | undefined>;

const withParts = (content: ContentBundle | undefined, id: string) => {
  const parts = partsOf(content, id);
  return parts.length ? { parts } : {};
};

/** Everything booked: one row per item with a real booking in the app (D1 is the only record). */
export function bookedRows(content: ContentBundle | undefined, reports: BookingReport[], parties?: Parties): BookedRow[] {
  const idx = buildIndex(content);
  const byTarget = new Map<string, BookingReport[]>();
  for (const r of reports.filter(isRealReport)) byTarget.set(r.target_id, [...(byTarget.get(r.target_id) ?? []), r]);
  const everyone = rosterTokens();
  const rows: BookedRow[] = [];
  for (const [id, rs] of byTarget) {
    const e = idx.get(id);
    const it = e ? anyItem(e) : {};
    const newest = [...rs].reverse();
    const cancel = rs.filter((r) => r.cancel_by).reduce<BookingReport | undefined>((a, r) => earlierDeadline(a, r), undefined);
    rows.push({
      entry: e,
      targetId: id,
      when: it.date ?? it.check_in,
      ref: newest.find((r) => r.confirmation_ref?.trim())?.confirmation_ref ?? undefined,
      provider: newest.find((r) => r.provider?.trim())?.provider ?? undefined,
      cancelBy: cancel?.cancel_by ?? undefined,
      cancel: cancel ? { cancel_by: cancel.cancel_by, cancel_at: cancel.cancel_at, cancel_tz: cancel.cancel_tz } : undefined,
      cancelPolicy: (cancel ?? newest.find((r) => r.cancel_policy))?.cancel_policy ?? undefined,
      // A booking that names nobody covers the item's expected party: the one a traveler saved, else everyone it is for (issue #76).
      tickets: ticketsFor(rs, expectedParty(it, everyone, parties?.get(id)), everyone),
      reports: rs,
      ...withParts(content, id),
    });
  }
  return rows.sort((a, b) => (a.when ?? "9999").localeCompare(b.when ?? "9999"));
}

/**
 * Booked rows whose free cancellation is still open and ends within `days` (by the cutoff's local
 * date), soonest first. An exact cutoff drops out the moment it passes; a date-only one at the end
 * of that day abroad.
 */
export function cancellationsEnding(rows: BookedRow[], now: number, days: number): BookedRow[] {
  const out: { row: BookedRow; ends: number }[] = [];
  for (const row of rows) {
    const d = cancelDeadline(row.cancel, now);
    if (!d?.open || d.daysLeft > days) continue;
    out.push({ row, ends: d.at ? Date.parse(d.at) : tripDayEnd(d.date) });
  }
  return out.sort((a, z) => a.ends - z.ends).map((x) => x.row);
}

/** Defensive: never show something that looks like a full card number. */
export function maskCards(s: string): string {
  return s.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => `•••• ${m.replace(/\D/g, "").slice(-4)}`);
}
