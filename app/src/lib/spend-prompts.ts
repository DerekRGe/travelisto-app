/**
 * "Did you pay for …?" prompts on Spend: someone has recorded a cost for a plan item (a booking, or a spend
 * linked to the item), and I'm on that item too but nothing records what mine cost.
 *
 *   spendPrompts({ me: "Blair", content, spends, reports, dismissals, today })
 *   // { open: [{ item: hillfield-tour, paidBy: [{ name: "Alex", row, share: 1 }] }], hidden: [] }
 *
 * Rules, in order (each one drops me from an item):
 *   1. The item is in the plan as decided (chosen, booked, confirmed), and is a hotel, restaurant, experience or leg.
 *   2. I'm on it. A leg: its `travelers`. Anything else: everyone, unless every day stop for it is for a group
 *      (`group: "Alex"`: only those names) or is marked "Optional" (nobody is assumed: no prompts at all).
 *      So Alex's optional scenic flight never asks Blair or Casey.
 *   3. Nothing covers me yet: no booking payment or linked spend whose split includes me, and no real
 *      booking naming me (a return ticket paid on the outbound leg, or a room someone else booked).
 *   4. It isn't on my Bookings → To book list (components/collab/bookings.ts `toBook`, the same per-traveler
 *      rule: a leg stays "to book" until everyone on it has booked). Logging that booking with its cost is
 *      already the way to record what I paid, so Spend doesn't ask twice. In practice legs only reach Spend
 *      when a booking covers me without a cost, and that's rule 3.
 *   5. Someone else on it has a cost recorded (the reason to ask).
 * Then a prompt I've hidden ("Someone else paid", "Not doing this": D1, per traveler) moves to `hidden`.
 */
import { useMemo } from "react";
import { toBook } from "@/lib/before-trip";
import { useContent } from "@/lib/content";
import { isRealReport, itemTravelers, reportTravelers } from "@/lib/booked";
import { buildIndex, isDecided, type IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { bookingPayments, type SpendRow } from "@/lib/spend";
import { useToday } from "@/lib/trip";
import { partsOf } from "@/shared/shares";
import type { BookingReport, Expense, SpendDismissal, SpendDismissReason } from "@/shared/api";
import type { ContentBundle, TransportLeg } from "@/shared/schema";
import { type Who } from "@/lib/identity";
import { rosterTokens, tokenOf, useRoster } from "@/lib/roster";

export interface PaidBy {
  name: string;
  /** The cost record: a booking payment or a linked spend. */
  row: SpendRow;
}
export interface SpendPrompt {
  item: IndexedItem;
  /** Who on the item has a cost recorded, and the record. The first is the one the prompt names. */
  paidBy: PaidBy[];
  /** Set when I hid it. */
  dismissed?: SpendDismissReason;
}

const PROMPTABLE = new Set(["hotel", "restaurant", "experience", "transport"]);
const OPTIONAL = /^\s*optional\b/i;

/** The item a spend row is for: a booking's item, or the item a typed-in spend was linked to. */
export const spendItem = (e: SpendRow): string | undefined => e.target_id ?? e.item_id ?? undefined;

/**
 * Who the plan has on an item (rule 2), as account ids (the roster's tokens). A leg: its travelers. Otherwise everyone, narrowed by its day stops:
 * stops with a `group` name only those people (`group_ids`); when every stop for it is optional, nobody is assumed ([]).
 */
export function whoIsOn(entry: IndexedItem, content: Pick<ContentBundle, "days" | "trip">): string[] {
  const everyone = rosterTokens();
  if (entry.kind === "transport") return itemTravelers(entry.item as TransportLeg, everyone);
  const stops = (content.days ?? []).flatMap((d) => d.stops ?? []).filter((s) => s.ref === entry.id);
  if (!stops.length) return [...everyone];
  if (stops.every((s) => OPTIONAL.test(s.title))) return [];
  const on = new Set<string>();
  for (const s of stops) {
    if (OPTIONAL.test(s.title)) continue;
    if (!s.group?.trim()) return [...everyone];
    const named = (s as { group_ids?: readonly string[] }).group_ids ?? [];
    for (const n of everyone) if (named.includes(n)) on.add(n);
  }
  return everyone.filter((n) => on.has(n));
}

export interface PromptInput {
  /** Who is asking: their account id (and name, for a cost row cached before ids). A bare string is a name-only person. */
  me: Who | string;
  content: ContentBundle;
  /** Every cost record: typed-in spends (with `item_id`) and every booking payment, payer-only ones too (`bookingPayments`). */
  spends: readonly SpendRow[];
  /** Active booking reports (for who's covered and the To book list). */
  reports: readonly BookingReport[];
  dismissals: readonly SpendDismissal[];
  today: string;
  index?: Map<string, IndexedItem>;
}

export function spendPrompts({ me, content, spends, reports, dismissals, today, index }: PromptInput): { open: SpendPrompt[]; hidden: SpendPrompt[] } {
  const idx = index ?? buildIndex(content);
  const who: Who = typeof me === "string" ? { name: me } : me;
  const meToken = tokenOf(who) ?? "";
  // A row names its people by id when it carries them (`split_ids`); a row from before ids is compared by name.
  const covers = (row: { split: readonly string[]; split_ids?: readonly string[] }) => (row.split_ids?.length ? row.split_ids.includes(meToken) : !!who.name && row.split.includes(who.name));
  const records = new Map<string, SpendRow[]>();
  for (const e of spends) {
    const id = spendItem(e);
    if (e.kind !== "expense" || !id || !e.split.length) continue;
    records.set(id, [...(records.get(id) ?? []), e]);
  }
  // My To book list, as the Bookings page works it out (rule 4).
  const mineToBook = new Set(
    toBook(content, [...reports], today)
      .filter((tb) => !tb.stillToBook || tb.stillToBook.includes(meToken))
      .map((tb) => tb.entry.id),
  );
  const reportsBy = new Map<string, BookingReport[]>();
  for (const r of reports) if (isRealReport(r)) reportsBy.set(r.target_id, [...(reportsBy.get(r.target_id) ?? []), r]);
  const hiddenAs = new Map(dismissals.filter((d) => !d.user || (d.user_id && who.id ? d.user_id === who.id : d.user === who.name)).map((d) => [d.item_id, d.reason]));

  const open: SpendPrompt[] = [];
  const hidden: SpendPrompt[] = [];
  for (const [id, rows] of records) {
    const entry = idx.get(id);
    if (!entry?.status || !isDecided(entry.status) || !PROMPTABLE.has(entry.kind)) continue; // 1
    const on = whoIsOn(entry, content);
    if (!on.includes(meToken)) continue; // 2
    if (rows.some(covers)) continue; // 3: a cost covers me
    const booked = reportsBy.get(id) ?? [];
    if (booked.some((r) => reportTravelers(r, on).includes(meToken))) continue; // 3: a booking names me
    if (mineToBook.has(id)) continue; // 4
    const paidBy: PaidBy[] = [];
    const seen = new Set<string>();
    // The payer first when they paid for themselves, then anyone else each record covers.
    for (const row of rows)
      for (const [i, name] of Array.from(row.split.entries()).sort(([, a], [, z]) => Number(z === row.paid_by) - Number(a === row.paid_by))) {
        const token = row.split_ids?.[i] ?? name;
        if (seen.has(token) || !on.includes(token)) continue;
        seen.add(token);
        paidBy.push({ name, row });
      }
    if (!paidBy.length) continue; // 5
    const dismissed = hiddenAs.get(id);
    (dismissed ? hidden : open).push({ item: entry, paidBy, ...(dismissed ? { dismissed } : {}) });
  }
  const when = (p: SpendPrompt) => {
    const it = p.item.item as { date?: string; check_in?: string };
    return it.date ?? it.check_in ?? "9999-12-31";
  };
  const order = (a: SpendPrompt, z: SpendPrompt) => when(a).localeCompare(when(z)) || a.item.id.localeCompare(z.item.id);
  return { open: open.sort(order), hidden: hidden.sort(order) };
}

/** One person's share of a cost record, in the currency it was paid in (for the form's hint). */
export const shareOf = (row: Pick<Expense, "amount" | "split"> & { shares?: Expense["shares"] }, who?: string) => {
  const parts = row.shares && who ? partsOf(row) : undefined;
  return parts && who && parts[who] != null ? parts[who] : Math.round((row.amount / Math.max(1, row.split.length)) * 100) / 100;
};

/** The prompts for whoever is signed in (Spend page and the Trip hub's count). */
export function useSpendPrompts(): { open: SpendPrompt[]; hidden: SpendPrompt[] } {
  const people = usePeople();
  const { data } = useContent();
  const today = useToday();
  const me = people.me ? { id: people.me.id, name: people.me.name } : undefined;
  const roster = useRoster();
  const reports = people.state?.bookings;
  const closed = people.state?.closed_bookings;
  const refunds = people.state?.refunds;
  return useMemo(() => {
    if (!me || !data || !people.state) return { open: [], hidden: [] };
    const index = buildIndex(data);
    const spends: SpendRow[] = [...people.expenses, ...bookingPayments([...(reports ?? []), ...(closed ?? [])], index, roster, refunds)];
    return spendPrompts({ me, content: data, spends, reports: reports ?? [], dismissals: people.spendDismissals, today, index });
  }, [me, data, people.state, people.expenses, roster, people.spendDismissals, reports, closed, refunds, today]);
}
