/**
 * What "Paid" fills in from a stop, so the traveler types only the amount (components/spend/PaidButton.tsx).
 *
 *   paidPrefill({ item, me, travelers, content, today })
 *   // { item_id: "bj-quanjude", description: "Quanjude Roast Duck", category: "food", date: "2026-11-10", city: "Northgate", split: ["Alex", "Blair", "Casey"] }
 *
 * The split is the people the plan has on that stop (lib/spend-prompts.ts `whoIsOn`: a group day for one
 * person is just them, an optional stop nobody is assumed on is just me). Without an item: the category
 * and day name it.
 */
import type { ContentBundle } from "@/shared/schema";
import type { ExpenseCategory } from "@/shared/api";
import { fmtDate } from "@/lib/dates";
import type { IndexedItem } from "@/lib/items";
import { categoryFor, CATEGORY_META } from "@/lib/spend";
import { nameOfToken } from "@/lib/roster";
import { whoIsOn } from "@/lib/spend-prompts";

export interface PaidPrefill {
  item_id?: string;
  description: string;
  /** True when `description` is only the default (category and day), not the stop's name. */
  generated: boolean;
  category: ExpenseCategory;
  date: string;
  city?: string;
  split: string[];
}

/** "Food · 10 Nov": what a spend with no name is called. */
export const defaultDescription = (category: ExpenseCategory, date: string) => `${CATEGORY_META[category].label} · ${fmtDate(date)}`;

/** The date an item happens on, when it has one: a leg's or experience's `date`, a hotel's check-in. */
export const itemDate = (entry: IndexedItem | undefined): string | undefined => {
  const it = entry?.item as { date?: string; check_in?: string } | undefined;
  return it?.date ?? it?.check_in ?? undefined;
};

export function paidPrefill(o: { item?: IndexedItem; date?: string; me: string; travelers: readonly string[]; content?: Pick<ContentBundle, "days" | "trip">; today: string; cityLabel?: (slug: string) => string | undefined }): PaidPrefill {
  const { item, me } = o;
  const date = o.date ?? itemDate(item) ?? o.today;
  if (!item) return { description: "", generated: true, category: "food", date, split: [...o.travelers] };
  const category = categoryFor(item);
  // The people on the stop are account ids, and so are the people the form is given (`travelers`); a form still given names gets the names.
  const on = o.content ? whoIsOn(item, o.content).flatMap((token) => (o.travelers.includes(token) ? [token] : (nameOfToken(token) ?? []))).filter((n) => o.travelers.includes(n)) : [...o.travelers];
  return {
    item_id: item.id,
    description: item.name_en,
    generated: false,
    category,
    date,
    ...(item.city ? { city: o.cityLabel?.(item.city) ?? item.city } : {}),
    split: on.length ? on : [me],
  };
}
