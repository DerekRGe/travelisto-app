/**
 * The rows of one kind of plan item, as the list screen shows them (roadmap 3.3): a key to open it by, a name, and the little
 * the list filters on (status and city). Pure.
 */
import type { CollectionId } from "./plan-fields";
import type { DraftData } from "./plan-draft";
import { nameOfItem, rowName } from "./plan-names";
import type { ItemCollection } from "@/shared/plan/source";

export interface ListRow {
  /** What the edit address and the write routes call it. */
  key: string;
  name: string;
  /** A second line: the city, the date, the folder. */
  sub: string;
  status?: string;
  city?: string;
}

const dayTitle = (d: { data: Record<string, unknown> }) => String(d.data.title ?? "");

export function listRows(coll: CollectionId, data: DraftData): ListRow[] {
  const s = data.source;
  if (coll in s.items) {
    return s.items[coll as ItemCollection].rows.map((r) => ({ key: r.id, name: rowName(r), sub: [r.city, r.date || r.check_in || r.arrive].filter(Boolean).join(" · "), status: r.status || undefined, city: r.city || undefined }));
  }
  switch (coll) {
    case "prep-tasks":
      return s.prepTasks.rows.map((r) => ({ key: r.id, name: r.title || r.id, sub: [r.topic, r.due].filter(Boolean).join(" · "), status: r.status || undefined }));
    case "prep-tips":
      return s.prepTips.rows.map((r) => ({ key: r.id, name: r.title || r.id, sub: [r.topic, r.kind].filter(Boolean).join(" · "), status: r.status || undefined }));
    case "budget":
      return s.budget.rows.map((r, i) => ({ key: data.budgetIds[i], name: rowName(r, "budget"), sub: [r.category, r.city, r.est_local].filter(Boolean).join(" · "), city: r.city || undefined }));
    case "images":
      return s.images.rows.map((r) => ({ key: r.id, name: nameOfItem(s, r.id), sub: r.permission, status: r.permission }));
    case "aliases":
      return s.aliases.rows.map((r) => ({ key: `${r.id}/${r.alias}`, name: r.alias, sub: nameOfItem(s, r.id) }));
    case "retired-facts":
      return s.retiredFacts.rows.map((r) => ({ key: r.pattern, name: r.pattern, sub: r.reason ?? "" }));
    case "days":
      return s.days.map((d) => ({ key: d.name.replace(/\.md$/, ""), name: dayTitle(d) || d.name, sub: [d.name.replace(/\.md$/, ""), String(d.data.city ?? "")].filter(Boolean).join(" · "), status: String(d.data.status ?? "") || undefined, city: String(d.data.city ?? "") || undefined }));
    case "pages":
      return s.pages.map((p) => ({ key: p.path, name: String(p.data.title ?? p.path), sub: p.path }));
    case "changesets":
      return s.changesets.map((c) => ({ key: String(c.data.id ?? c.name), name: String(c.data.title ?? c.name), sub: String(c.data.date ?? "") }));
    case "notes":
      return s.notes.map((n) => ({ key: n.path, name: n.path, sub: "" }));
    default:
      return [];
  }
}

/** Rows that match what was typed (in the name or the line under it), a status and a city; "" means any. */
export function filterRows(rows: readonly ListRow[], query: string, status: string, city: string): ListRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => (!q || `${r.name} ${r.sub} ${r.key}`.toLowerCase().includes(q)) && (!status || r.status === status) && (!city || r.city === city));
}

/** The ids in the order they would have after moving one place by one step (or the same ids at the ends). */
export function moved(keys: readonly string[], key: string, by: -1 | 1): string[] {
  const i = keys.indexOf(key);
  const j = i + by;
  if (i === -1 || j < 0 || j >= keys.length) return [...keys];
  const next = [...keys];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}
