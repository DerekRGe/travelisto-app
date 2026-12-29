/** What a journal post can link to: that day's plan first, then anything in the plan by name. */
import { type IndexedItem } from "@/lib/items";
import { nightOf } from "@/lib/nights";
import { norm, score } from "@/lib/search-score";
import { JOURNAL_ITEM_KINDS, type JournalItem, type JournalItemKind, type JournalKind } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";

const linkable = (x: IndexedItem | undefined): x is IndexedItem & { kind: JournalItemKind } => !!x && x.status !== "rejected" && (JOURNAL_ITEM_KINDS as readonly string[]).includes(x.kind);

export const journalItem = (x: IndexedItem & { kind: JournalItemKind }): JournalItem => ({ id: x.id, kind: x.kind, name: x.name_en, ...(x.name_local ? { name_local: x.name_local } : {}) });

export const kindFor = (item: JournalItem): JournalKind => (item.kind === "restaurant" ? "food" : item.kind === "hotel" ? "hotel" : item.kind === "transport" ? "travel" : "experience");

export function itemById(index: Map<string, IndexedItem>, id: string): JournalItem | undefined {
  const x = index.get(id);
  return linkable(x) ? journalItem(x) : undefined;
}

/** The day's stops, its trains and flights, then that night's hotel. A metro hop or a taxi is search-only. */
export function dayItems(data: ContentBundle | undefined, index: Map<string, IndexedItem>, date: string): JournalItem[] {
  const day = data?.days.find((d) => d.date === date);
  const bed = nightOf(data, date).hotel?.id;
  const ids = [...(day?.stops.flatMap((s) => (s.ref ? [s.ref] : [])) ?? []), ...(data?.transport.filter((l) => l.date === date).map((l) => l.id) ?? []), ...(bed ? [bed] : [])];
  const hop = new Set(data?.transport.filter((l) => !["flight", "hsr", "train"].includes(l.kind)).map((l) => l.id));
  return [...new Set(ids)].flatMap((id) => (hop.has(id) ? [] : (itemById(index, id) ?? [])));
}

/** Anything in the plan, what's been chosen first. */
export function searchItems(index: Map<string, IndexedItem>, query: string, limit = 8): JournalItem[] {
  const terms = norm(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return [...index.values()]
    .flatMap((x) => {
      if (!linkable(x)) return [];
      const s = score(terms, x.name_en, `${x.name_local ?? ""} ${x.city ?? ""} ${x.id}`);
      return s ? [{ x, s: s + (x.status === "chosen" ? 30 : 0) }] : [];
    })
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ x }) => journalItem(x));
}
