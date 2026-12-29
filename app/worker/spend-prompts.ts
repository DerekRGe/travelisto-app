/**
 * Spend's "Did you pay for …?" prompts (src/lib/spend-prompts.ts) are worked out in the app; only a traveler
 * hiding one is stored here (migration 0028): "Someone else paid" (`covered`) or "Not doing this" (`skip`).
 * One row per traveler per item, only ever their own; clearing it (reason null) brings the prompt back.
 * Travelers only: userAuth refuses family members before any route runs.
 */
import { z } from "zod";
import { SPEND_DISMISS_REASONS, type SpendDismissal } from "../src/shared/api";
import { requireKnownTarget } from "./catalog";
import { all, now, type Row } from "./db";
import { named } from "./people";
import type { App } from "./env";
import { parse, targetId } from "./http";
import { log } from "./log";
import { tripData } from "./trip-context";

const body = z
  .object({
    item_id: targetId,
    /** null brings the prompt back. */
    reason: z.enum(SPEND_DISMISS_REASONS).nullable(),
  })
  .strict();

const out = (r: Row): SpendDismissal => named(r, { user_id: "user" }) as unknown as SpendDismissal;

/** For /api/state: this traveler's hidden prompts. Fails soft, so a preview ahead of migration 0028 still loads. */
export async function spendPromptState(db: D1Database, userId: string): Promise<{ spend_dismissals: SpendDismissal[] }> {
  try {
    const rows = await all<Row>(db, "SELECT item_id,user_id,reason,created_at FROM spend_prompt_dismissals WHERE user_id=? ORDER BY created_at ASC", userId);
    return { spend_dismissals: rows.map(out) };
  } catch (e) {
    log.warn("db.read_degraded", { part: "spend_prompts" }, { err: e });
    return { spend_dismissals: [] };
  }
}

export function registerSpendPromptRoutes(app: App) {
  app.put("/spend/prompts", async (c) => {
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    const user = c.get("user");
    const userId = c.get("userId");
    const db = tripData();
    if (d.reason === null) {
      // Bringing one back never needs the item to still be in the plan.
      await db.prepare("DELETE FROM spend_prompt_dismissals WHERE user_id=? AND item_id=?").bind(userId, d.item_id).run();
      return c.json({ ok: true });
    }
    const unknown = await requireKnownTarget(c, d.item_id, "items");
    if (unknown) return unknown;
    const row: SpendDismissal = { item_id: d.item_id, user, user_id: userId, reason: d.reason, created_at: now() };
    await db
      .prepare(
        `INSERT INTO spend_prompt_dismissals (user_id,item_id,reason,created_at) VALUES (?,?,?,?)
         ON CONFLICT(user_id,item_id) DO UPDATE SET reason=excluded.reason, created_at=excluded.created_at`,
      )
      .bind(userId, row.item_id, row.reason, row.created_at)
      .run();
    return c.json(row);
  });
}
