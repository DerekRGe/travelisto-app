/**
 * What `POST /api/plan/check` says, for a person (roadmap 3.3). The builder's messages name a file and a line (`data/restaurants.csv:5
 * (lx-fish-grill): …`) because they were written for a folder of files. Here each is turned into the name of the row and a link to
 * its form, and the few the builder says in file terms are said in plain words.
 */
import { CSV_FILES, ITEM_COLLECTIONS, type PlanSource } from "@/shared/plan/source";
import type { CollectionId } from "./plan-fields";

export interface Located {
  coll: CollectionId;
  key: string;
}

export interface Explained {
  /** Where the problem is, when the message names a row. */
  at?: Located;
  /** The message without its file and line. */
  text: string;
}

const FILE_OF: Record<string, CollectionId> = Object.fromEntries([
  ...ITEM_COLLECTIONS.map((c) => [CSV_FILES[c], c]),
  [CSV_FILES.prepTasks, "prep-tasks"],
  [CSV_FILES.prepTips, "prep-tips"],
  [CSV_FILES.images, "images"],
  [CSV_FILES.budget, "budget"],
]);

/** The ids of the plan's items, by collection. */
function itemIds(source: PlanSource): Map<string, CollectionId> {
  const ids = new Map<string, CollectionId>();
  for (const c of ITEM_COLLECTIONS) for (const r of source.items[c].rows) if (r.id) ids.set(r.id, c);
  return ids;
}

/** `⚠`, "(advisory)" and the blank lines the builder puts round a warning. */
const tidy = (m: string) => m.replace(/^[\s⚠]+/u, "").replace(/\s*\(advisory\)\s*$/u, "").trim();

/** The row a message is about, and the message without its file and line. */
export function explain(message: string, source: PlanSource, budgetIds: readonly string[]): Explained {
  const m = tidy(message);
  const day = m.match(/^itinerary\/days\/(\d{4}-\d{2}-\d{2})\.md:\s*(.*)$/s);
  if (day) return { at: { coll: "days", key: day[1] }, text: day[2] };
  const set = m.match(/^data\/changesets\/(.+?)\.md:\s*(.*)$/s);
  if (set) return { at: { coll: "changesets", key: set[1] }, text: set[2] };
  const file = m.match(/^(\S+\.csv)(?::(\d+))?(?: \(([^)]*)\))?:\s*(.*)$/s);
  if (file) {
    const coll = FILE_OF[file[1]];
    const line = file[2] ? Number(file[2]) - 2 : -1;
    if (coll === "budget") return { ...(budgetIds[line] ? { at: { coll, key: budgetIds[line] } } : {}), text: file[4] };
    const rows = coll ? (coll === "prep-tasks" ? source.prepTasks : coll === "prep-tips" ? source.prepTips : coll === "images" ? source.images : source.items[coll as (typeof ITEM_COLLECTIONS)[number]])?.rows : undefined;
    const id = file[3] && file[3] !== "?" ? file[3] : rows?.[line]?.id;
    if (coll && id) return { at: { coll, key: id }, text: file[4] };
    // No line: "data/transport.csv: "tr-x" is part of…" names the row in its words.
    return { ...atToken(file[4], source), text: file[4] };
  }
  const page = m.match(/^((?:research|logistics|packing|trip|bookings|budget)\/\S+\.md):\s*(.*)$/s);
  if (page) return { at: { coll: "pages", key: page[1] }, text: page[2] };
  return { ...atToken(m, source), text: m };
}

/** A message that names an id of the plan in its words: the row it is. */
function atToken(message: string, source: PlanSource): { at?: Located } {
  const ids = itemIds(source);
  for (const token of message.match(/[a-z0-9][a-z0-9-]*/g) ?? []) {
    const coll = ids.get(token);
    if (coll) return { at: { coll, key: token } };
  }
  return {};
}
