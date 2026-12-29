/**
 * What the edit screens need beside the draft's rows (roadmap 3.3): the time each row was last written, so a write can say which
 * version of the row it was made from (`base`, a 409 when someone else changed it first), and the key of each budget row, which has
 * none in its record (the URL carries its counter). Read with the draft, in one batch. Since roadmap H.8 each row's `revision` too, which a
 * write may send as `base_revision`.
 */
import type { PlanStamps, StampedPart } from "../../src/shared/plan/draft";

const PARTS: { part: StampedPart; table: string; key: string }[] = [
  { part: "items", table: "plan_items", key: "id" },
  { part: "prep-tasks", table: "plan_prep_tasks", key: "id" },
  { part: "prep-tips", table: "plan_prep_tips", key: "id" },
  { part: "images", table: "plan_images", key: "item_id" },
  { part: "days", table: "plan_days", key: "date" },
  { part: "changesets", table: "plan_changesets", key: "id" },
  { part: "pages", table: "plan_pages", key: "path" },
  { part: "notes", table: "plan_notes", key: "path" },
  { part: "budget", table: "plan_budget_rows", key: "id" },
];

export async function readStamps(db: D1Database): Promise<PlanStamps> {
  const results = await db.batch([...PARTS.map((p) => db.prepare(`SELECT ${p.key} AS k, updated_at AS at, revision AS rev FROM ${p.table}`)), db.prepare("SELECT id FROM plan_budget_rows ORDER BY position")]);
  const rows = (i: number) => (results[i].results ?? []) as { k: string | number; at: string; rev: number }[];
  const stamps = Object.fromEntries(PARTS.map((p, i) => [p.part, Object.fromEntries(rows(i).map((r) => [String(r.k), r.at]))])) as PlanStamps["stamps"];
  const revisions = Object.fromEntries(PARTS.map((p, i) => [p.part, Object.fromEntries(rows(i).map((r) => [String(r.k), Number(r.rev)]))])) as NonNullable<PlanStamps["revisions"]>;
  const budgetIds = ((results[PARTS.length].results ?? []) as { id: number }[]).map((r) => Number(r.id));
  return { stamps, revisions, budgetIds };
}
