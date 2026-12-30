/**
 * What a plan row is called, and where the rows are (roadmap 3.3): the names the edit screens show in lists and in the "About"
 * choosers, read from the draft's source. Pure.
 */
import { destSlug } from "@/lib/items";
import { ITEM_COLLECTIONS, type ItemCollection, type PlanSource, type Row } from "@/shared/plan/source";
import type { CollectionId } from "./plan-fields";

/** The words a row is called by, best first. */
export function rowName(row: Row, coll?: CollectionId): string {
  if (coll === "budget") return row.item || row.category || "";
  if (coll === "aliases") return `${row.alias ?? ""}`;
  if (coll === "retired-facts") return row.pattern ?? "";
  return row.name_en || row.title || row.id || "";
}

export interface ItemChoice {
  id: string;
  name: string;
  coll: ItemCollection;
}

/** Every item of the plan a stop, a photo or a budget row may point at, in each collection's order. */
export function itemChoices(source: PlanSource, only?: readonly ItemCollection[]): ItemChoice[] {
  return ITEM_COLLECTIONS.filter((c) => !only || only.includes(c)).flatMap((c) => source.items[c].rows.filter((r) => r.id).map((r) => ({ id: r.id, name: r.name_en || r.id, coll: c })));
}

/** The name of the item with this id, or the id when it is not in the plan. */
export function nameOfItem(source: PlanSource, id: string): string {
  for (const c of ITEM_COLLECTIONS) {
    const r = source.items[c].rows.find((x) => x.id === id);
    if (r) return r.name_en || id;
  }
  return id;
}

/** The ids already used by an item of any kind: a new one must be different (they share one name space). */
export function takenIds(source: PlanSource): Set<string> {
  return new Set(ITEM_COLLECTIONS.flatMap((c) => source.items[c].rows.map((r) => r.id)));
}

/** The cities the plan has, by the word a row's `city` holds (`lisbon`, not the destination's id `dest-lisbon`) and name. */
export function cityChoices(source: PlanSource): { id: string; name: string }[] {
  return source.items.destinations.rows.map((r) => ({ id: destSlug({ id: r.id }), name: r.name_en || destSlug({ id: r.id }) }));
}

/** What someone typed as a city, as rows hold it: a destination's name or id becomes its word; anything else stays as typed. */
export function cityWord(text: string, source: PlanSource): string {
  const typed = text.trim().toLowerCase();
  const row = source.items.destinations.rows.find((r) => [r.name_en?.toLowerCase(), r.name_local?.toLowerCase(), r.id].includes(typed));
  return typed && row ? destSlug({ id: row.id }) : text;
}
