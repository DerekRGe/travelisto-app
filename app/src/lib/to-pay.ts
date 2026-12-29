/**
 * What's still to pay on bookings, for the screens (src/shared/to-pay.ts has the rules): each with its plan item,
 * when it falls due (the item's date; a hotel's check-in) and words for it.
 *
 *   const due = useToPay();                // [{ title: "The Rest", due: "2027-02-02", amount: 790, currency: "local currency", … }]
 *   dueWords(due[0])                       // "Pay at check-in, Tue 2 Feb"
 *   fmtDue(790, "local currency")                     // "€790"
 *
 * Travelers only: family members never get bookings (worker/state.ts), so for them this is always empty.
 */
import { useMemo } from "react";
import { t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import { useContent } from "@/lib/content";
import { buildIndex, type IndexedItem } from "@/lib/items";
import { itemDate } from "@/lib/paid-prefill";
import { usePeople } from "@/lib/people";
import { fmtPaid, itemTitle } from "@/lib/spend";
import { type BookingReport, type ExpenseCurrency } from "@/shared/api";
import { stillToPay, type ToPay } from "@/shared/to-pay";
import { enterableCurrencies } from "@/shared/trip-settings";

export interface DueItem extends ToPay {
  entry?: IndexedItem;
  title: string;
  /** When it falls due: its own due day (`due_on`), else the item's date (a hotel's check-in). Undefined when neither. */
  due?: string;
}

/** "€790" (a known currency), else "790 XYZ". */
export const fmtDue = (amount: number, currency: string) =>
  (enterableCurrencies() as readonly string[]).includes(currency) ? fmtPaid(amount, currency as ExpenseCurrency) : `${amount} ${currency}`;

/** "Pay at check-in, Wed 10 Feb" (the default day), "Pay by Fri 5 Feb" (its own due day), "Pay on Thu 11 Feb", "Pay later". */
export const dueWords = (d: Pick<DueItem, "entry" | "due" | "due_on">) => {
  const m = t.money.toPay;
  if (!d.due) return m.later;
  if (d.due_on && d.due_on !== itemDate(d.entry)) return m.payBy(fmtDay(d.due));
  return d.entry?.kind === "hotel" ? m.atCheckIn(fmtDay(d.due)) : m.onDay(fmtDay(d.due));
};

/** Every booking with money still to pay, earliest due first. */
export function toPayList(reports: readonly BookingReport[], index: Map<string, IndexedItem>): DueItem[] {
  return stillToPay(reports)
    .map((p) => {
      const entry = index.get(p.target_id);
      return { ...p, entry, title: entry ? itemTitle(entry) : (p.report.provider ?? p.target_id), due: p.due_on ?? itemDate(entry) };
    })
    .sort((a, z) => (a.due ?? "9999").localeCompare(z.due ?? "9999") || a.title.localeCompare(z.title));
}

/** What's still to pay, for whoever is signed in (empty for family). */
export function useToPay(): DueItem[] {
  const people = usePeople();
  const { data } = useContent();
  const reports = people.state?.bookings;
  // The plan's index only when something is owed (most of the time nothing is).
  return useMemo(() => (data && reports && stillToPay(reports).length ? toPayList(reports, buildIndex(data)) : []), [data, reports]);
}
