/**
 * Who is booking each to-book item (migration 0039, ItemOwner in src/shared/api.ts). One row per item for the
 * whole group; any traveler may claim an item, hand it to another traveler or release it (reversible, no vote).
 * Travelers only: userAuth refuses family members. Flights are booked one person at a time, so the app shows
 * per-person state for them rather than an owner (the endpoint doesn't forbid one).
 */
import { z } from "zod";
import type { ItemOwner } from "../src/shared/api";
import { requireKnownTarget } from "./catalog";
import { all, now, type Row } from "./db";
import type { App } from "./env";
import { err, parse, targetId } from "./http";
import { log } from "./log";
import { namedRows, resolveMember } from "./people";
import { tripData } from "./trip-context";

/** `owner`: a traveler's account id, or for one release their display name; null releases the item. */
const ownerBody = z.object({ item_id: targetId, owner: z.string().trim().min(1).max(100).nullable() }).strict();
const OWNER_NAMES = { owner_id: "owner", set_by_id: "set_by" } as const;

/** For /api/state. Fails soft, so a preview ahead of migration 0039 still loads. */
export async function ownerState(db: D1Database): Promise<{ item_owners: ItemOwner[] }> {
  try {
    return { item_owners: namedRows(await all<Row>(db, "SELECT item_id,owner_id,set_by_id,set_at FROM item_owners ORDER BY set_at ASC"), OWNER_NAMES) as unknown as ItemOwner[] };
  } catch (e) {
    log.warn("db.read_degraded", { part: "item_owners" }, { err: e });
    return { item_owners: [] };
  }
}

export function registerOwnerRoutes(app: App) {
  app.put("/bookings/owner", async (c) => {
    const [d, bad] = await parse(c, ownerBody);
    if (bad) return bad;
    const unknown = await requireKnownTarget(c, d.item_id, "items");
    if (unknown) return unknown;
    if (d.owner === null) {
      await tripData().prepare("DELETE FROM item_owners WHERE item_id=?").bind(d.item_id).run();
      return c.json({ ok: true });
    }
    const owner = resolveMember(d.owner, { travelersOnly: true });
    if (!owner) return err(c, 400, "The owner must be one of the travelers");
    const stored = { item_id: d.item_id, owner_id: owner, set_by_id: c.get("userId"), set_at: now() };
    await tripData().prepare(
      `INSERT INTO item_owners (item_id,owner_id,set_by_id,set_at) VALUES (?,?,?,?)
       ON CONFLICT(item_id) DO UPDATE SET owner_id=excluded.owner_id, set_by_id=excluded.set_by_id, set_at=excluded.set_at`,
    )
      .bind(stored.item_id, stored.owner_id, stored.set_by_id, stored.set_at)
      .run();
    return c.json(namedRows([stored], OWNER_NAMES)[0] as unknown as ItemOwner);
  });
}
