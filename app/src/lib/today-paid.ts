/**
 * Stops on a trip day that someone probably paid for, and nothing records it yet (components/spend/TodayPaidPrompts.tsx).
 *
 *   todayPaid({ date, me, content, spends, reports, outcomes, dismissals }) // [{ item, why: "went" | "booked" }]
 *
 * A stop of the day is offered when its plan item is a hotel (its check-in day), restaurant, experience or
 * leg, and either the stop was marked Went (stop outcome "done") or the item is booked. It is dropped when
 * I'm not on it (`whoIsOn`), when a linked spend or booking payment already covers me, when a booking names
 * me, or when I hid it ("spend_prompt_dismissals"). Unlike "Did you pay for …?" it doesn't wait for someone
 * else to record a cost first.
 *
 * First come bookings with money still to pay (src/shared/to-pay.ts: a hotel paid at check-in) that fell due on or
 * before the day, for anyone the booking covers: "Paid The Rest? €790" (why "due"). They stay, day after day,
 * until someone marks them paid; hiding doesn't apply to them.
 */
import { isRealReport, reportTravelers } from "@/lib/booked";
import { isBooked, type IndexedItem } from "@/lib/items";
import type { Who } from "@/lib/identity";
import { itemDate } from "@/lib/paid-prefill";
import { tokenOf } from "@/lib/roster";
import { spendItem, whoIsOn } from "@/lib/spend-prompts";
import type { SpendRow } from "@/lib/spend";
import type { BookingReport, SpendDismissal } from "@/shared/api";
import { stopKeys } from "@/shared/stops";
import type { ContentBundle } from "@/shared/schema";
import type { DueItem } from "@/lib/to-pay";

const KINDS = new Set(["hotel", "restaurant", "experience", "transport"]);

export interface TodayPaid {
  item: IndexedItem;
  why: "went" | "booked" | "due";
  /** why "due": what's still to pay on its booking */
  due?: DueItem;
}

export function todayPaid(o: {
  date: string;
  /** Who is asking: their account id (and name, for a cost row cached before ids). */
  me: Who | string;
  content: ContentBundle;
  index: Map<string, IndexedItem>;
  /** Typed-in spends and booking payments (`bookingPayments`), as the Spend page lists them. */
  spends: readonly SpendRow[];
  reports: readonly BookingReport[];
  outcomes: ReadonlyMap<string, { outcome: string }>;
  dismissals: readonly SpendDismissal[];
  /** What's still to pay on bookings (lib/to-pay.ts toPayList). */
  toPay?: readonly DueItem[];
}): TodayPaid[] {
  const who: Who = typeof o.me === "string" ? { name: o.me } : o.me;
  const meToken = tokenOf(who) ?? "";
  const covers = (row: { split: readonly string[]; split_ids?: readonly string[] }) => (row.split_ids?.length ? row.split_ids.includes(meToken) : !!who.name && row.split.includes(who.name));
  const dueNow: TodayPaid[] = [];
  for (const d of o.toPay ?? []) {
    if (!d.entry || !d.due || d.due > o.date) continue;
    if (!reportTravelers(d.report, whoIsOn(d.entry, o.content)).includes(meToken)) continue;
    dueNow.push({ item: d.entry, why: "due", due: d });
  }
  const day = o.content.days.find((d) => d.date === o.date);
  if (!day) return dueNow;
  const keys = stopKeys(o.date, day.stops);
  const hidden = new Set(o.dismissals.filter((d) => !d.user || (d.user_id && who.id ? d.user_id === who.id : d.user === who.name)).map((d) => d.item_id));
  const out: TodayPaid[] = [...dueNow];
  const seen = new Set<string>(dueNow.map((x) => x.item.id));
  day.stops.forEach((s, i) => {
    const item = s.ref ? o.index.get(s.ref) : undefined;
    if (!item || seen.has(item.id) || !KINDS.has(item.kind) || hidden.has(item.id)) return;
    const went = o.outcomes.get(keys[i])?.outcome === "done";
    const booked = !!item.status && isBooked(item.status) && (item.kind !== "hotel" || itemDate(item) === o.date);
    if (!went && !booked) return;
    seen.add(item.id);
    const on = whoIsOn(item, o.content);
    if (!on.includes(meToken)) return;
    if (o.spends.some((e) => e.kind === "expense" && spendItem(e) === item.id && covers(e))) return;
    if (o.reports.some((r) => isRealReport(r) && r.target_id === item.id && reportTravelers(r, on).includes(meToken))) return;
    out.push({ item, why: went ? "went" : "booked" });
  });
  return out;
}
