/** Shared checklist ticks. */
import { z } from "zod";
import type { ChecklistTick } from "../src/shared/api";
import { requireKnownTarget } from "./catalog";
import { now } from "./db";
import type { App } from "./env";
import { parse, targetId } from "./http";
import { tripData } from "./trip-context";

const checklistBody = z.object({ item_id: targetId, done: z.boolean() });

export function registerChecklistRoutes(app: App) {
  app.put("/checklist", async (c) => {
    const [d, bad] = await parse(c, checklistBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.item_id, "tasks");
    if (unknown) return unknown;
    const tick: ChecklistTick = { item_id: d.item_id, user: c.get("user"), user_id: c.get("userId"), done: d.done, updated_at: now() };
    await tripData().prepare(
      `INSERT INTO checklist (item_id,user_id,done,updated_at) VALUES (?,?,?,?)
       ON CONFLICT(item_id,user_id) DO UPDATE SET done=excluded.done, updated_at=excluded.updated_at`,
    )
      .bind(tick.item_id, c.get("userId"), tick.done ? 1 : 0, tick.updated_at)
      .run();
    return c.json(tick);
  });
}
