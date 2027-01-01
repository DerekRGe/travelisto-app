/**
 * Explore options a traveler added by hand, served at once (src/shared/explore-added.ts says why and to whom).
 *
 * The owner of each fact stays where it was: the option is its row of the draft (`plan_items`, written through the plan's write path and
 * checked by its schema), "added by hand" is its Quick Add line in `plan_changes` (migration 0096), "not published yet" is that line's
 * NULL `version`, and "the routine has filled it in" is that line's `details_at` (migration 0099). This file only reads them together.
 *
 * Which line speaks for a row (`QUICK_ADD_LINE`): the Quick Add line that made the row as it stands now. A line thrown away by a reset
 * or a restore (`version = 0`, worker/plan/history.ts) speaks for nothing, and neither does one followed by another add or a removal
 * of that id: an id used again is another option, and an old line must not mark it, list it twice or open it to reactions.
 *
 * Only a row that is still `suggested` is served before a publish: an option someone has since turned down, or moved on to another
 * status in Edit plan, reaches people the way every plan edit does, with the next publish. No other unpublished edit is served.
 */
import { emptyOn, type Read } from "../reads";
import { type ExploreAdded, type ExploreAddedItem, isExploreAddedKind } from "../../src/shared/explore-added";
import { ITEM_SCHEMA } from "./collections";

/** A condition on `plan_changes c`: the Quick Add line of the row `c.row_id` as it stands now (see above). */
export const QUICK_ADD_LINE = `c.quick_add = 1 AND c.tbl = 'plan_items' AND c.action = 'add' AND COALESCE(c.version, -1) <> 0
  AND NOT EXISTS (SELECT 1 FROM plan_changes n WHERE n.tbl = 'plan_items' AND n.row_id = c.row_id AND n.id > c.id AND n.action IN ('add', 'remove'))`;

/**
 * A condition on `plan_changes c`: the routine has said the row is filled in, and what it wrote is not published yet (a change line of
 * the row, up to the newest one the routine's word covers, has no version). It matters for a row that was published before the routine
 * filled it in: people are shown that row as published, without the details, until a publish carries them.
 */
const DETAILS_UNPUBLISHED = `EXISTS (SELECT 1 FROM plan_changes e WHERE e.tbl = 'plan_items' AND e.row_id = c.row_id AND e.id <= c.details_change AND e.version IS NULL)`;

interface Line {
  id: string;
  version: number | null;
  details_at: string | null;
  details_unpublished: number;
  kind: string;
  status: string | null;
  data: string;
}

/** The Quick Add lines that still matter to a reader (unpublished, not filled in, or filled in with the details not published yet), with the draft row each one added. */
const LINES = `SELECT c.row_id AS id, c.version, c.details_at, ${DETAILS_UNPUBLISHED} AS details_unpublished, i.kind, i.status, i.data
  FROM plan_changes c JOIN plan_items i ON i.id = c.row_id
  WHERE ${QUICK_ADD_LINE} AND (c.version IS NULL OR c.details_at IS NULL OR ${DETAILS_UNPUBLISHED})
  ORDER BY c.id`;

function itemOf(line: Line): ExploreAddedItem | null {
  try {
    const parsed = ITEM_SCHEMA[line.kind]?.safeParse(JSON.parse(line.data));
    return parsed?.success ? (parsed.data as ExploreAddedItem) : null;
  } catch {
    return null;
  }
}

/**
 * For /api/state (travelers only): the options, and when the plan they are read beside was published. ONE batch, so one snapshot: a
 * publish cannot land between the two reads and leave a reader with the new list (the option gone from it, now the plan's) under the
 * old publish time, which is what tells an open page to read the plan again (src/lib/content.ts).
 */
export const exploreAddedRead = (db: D1Database): Read<{ explore_added: ExploreAdded[]; plan_published_at?: string | null }> => ({
  // The publish time is read with the list, always in one batch, and that is the one served: a publish between two reads would otherwise pair
  // the old list with the new time, and an open page would not know to read the plan again.
  stmts: [db.prepare(LINES), db.prepare("SELECT published_at FROM plan_versions ORDER BY version DESC LIMIT 1")],
  out: ([lines, version]) => ({ explore_added: addedIn(lines as unknown as Line[]), plan_published_at: (version[0]?.published_at as string | undefined) ?? null }),
  // No publish time here: /api/state then gives the one it reads with the lists that must be there.
  failed: emptyOn("explore_added", { explore_added: [] }),
});

function addedIn(lines: Line[]): ExploreAdded[] {
  const out: ExploreAdded[] = [];
  for (const l of lines) {
    if (!isExploreAddedKind(l.kind) || l.status === "rejected") continue;
    if (l.version !== null) {
      // The plan holds the row: the entry only carries its mark, until the details are filled in and a publish has carried them.
      if (l.details_at === null || l.details_unpublished) out.push({ id: l.id, kind: l.kind, details_coming: true });
      continue;
    }
    if (l.status !== "suggested") continue;
    const item = itemOf(l);
    if (item) out.push({ id: l.id, kind: l.kind, details_coming: l.details_at === null, item });
  }
  return out;
}

/** Whether an id is a hand-added option still in the draft: people may react to it and discuss it before a publish lists it in the plan. */
export async function isHandAdded(db: D1Database, id: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM plan_changes c JOIN plan_items i ON i.id = c.row_id WHERE ${QUICK_ADD_LINE} AND c.row_id = ? AND i.status = 'suggested' LIMIT 1`)
    .bind(id)
    .first<{ found: number }>();
  return !!row;
}

/** What the routine worked on: the option, its Quick Add line (`quickAddChanges` in the triage status) and the row's revision as the routine left it. */
export interface FilledItem {
  id: string;
  change: number;
  revision: number;
}

/**
 * The routine says it has filled these options in (or left in each row's notes what it could not find): their "details coming" mark
 * clears, at once for a row no publish holds, and for a published one when a publish carries what the routine wrote.
 *
 * Its word is about one row as it read it. `stale`: the row has another revision now (a person edited it meanwhile), so the routine
 * has not seen what is there; nothing is marked, and it reads the row again. `unknown`: that Quick Add line does not speak for that id
 * (not a hand-added option, or the id was used again since the run began). Saying it again of a line already marked changes nothing.
 */
export async function markFilled(db: D1Database, items: readonly FilledItem[], now: string): Promise<{ filled: string[]; stale: string[]; unknown: string[] }> {
  const unique = [...new Map(items.map((i) => [i.id, i])).values()];
  const results = unique.length
    ? await db.batch(
        unique.flatMap((i) => [
          db
            .prepare(
              `UPDATE plan_changes AS c SET details_at = ?, details_change = (SELECT MAX(e.id) FROM plan_changes e WHERE e.tbl = 'plan_items' AND e.row_id = c.row_id)
                WHERE c.id = ? AND c.row_id = ? AND c.details_at IS NULL AND ${QUICK_ADD_LINE} AND EXISTS (SELECT 1 FROM plan_items i WHERE i.id = c.row_id AND i.revision = ?)`,
            )
            .bind(now, i.change, i.id, i.revision),
          db.prepare(`SELECT c.details_at FROM plan_changes c JOIN plan_items i ON i.id = c.row_id WHERE c.id = ? AND c.row_id = ? AND ${QUICK_ADD_LINE}`).bind(i.change, i.id),
        ]),
      )
    : [];
  const out = { filled: [] as string[], stale: [] as string[], unknown: [] as string[] };
  unique.forEach((item, n) => {
    const line = results[n * 2 + 1].results?.[0] as { details_at: string | null } | undefined;
    (!line ? out.unknown : line.details_at !== null ? out.filled : out.stale).push(item.id);
  });
  return out;
}
