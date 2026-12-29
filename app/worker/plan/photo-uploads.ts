/**
 * Place photos travelers uploaded that no publish holds yet (roadmap O.9), served with /api/state (travelers only) so the group sees an
 * upload at once, as an Explore option added by hand is (worker/plan/explore-added.ts). The owner of each fact stays where it was: the
 * photo is its row of the draft (`plan_images`, written through the plan's write path and checked there), and "not published yet" is a
 * line of `plan_changes` for that row with no version. A publish puts it in the plan everyone reads, followers included, and it leaves
 * this list. Only an `uploaded` record is served this way: no other unpublished edit is.
 */
import type { PhotoUpload } from "../../src/shared/api";
import { ImageRow } from "../../src/shared/schema";

const LINES = `SELECT i.item_id, i.data FROM plan_images i
  WHERE json_extract(i.data, '$.permission') = 'uploaded'
    AND EXISTS (SELECT 1 FROM plan_changes c WHERE c.tbl = 'plan_images' AND c.row_id = i.item_id AND c.version IS NULL)
  ORDER BY i.item_id`;

export async function photoUploadState(db: D1Database): Promise<{ photo_uploads: PhotoUpload[] }> {
  const rows = (await db.prepare(LINES).all<{ item_id: string; data: string }>()).results ?? [];
  const out: PhotoUpload[] = [];
  for (const r of rows) {
    let parsed: ReturnType<typeof ImageRow.safeParse>;
    try {
      parsed = ImageRow.safeParse(JSON.parse(r.data));
    } catch {
      continue;
    }
    if (!parsed.success || parsed.data.id !== r.item_id) continue;
    const { id, creator: _c, permission: _p, evidence: _e, checked_on: _d, ...photo } = parsed.data;
    out.push({ item_id: id, photo });
  }
  return { photo_uploads: out };
}
