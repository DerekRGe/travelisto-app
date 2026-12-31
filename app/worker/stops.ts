/**
 * Optional stops marked Went or Skipped (migration 0029, src/shared/stops.ts), and days whose stops were dragged
 * into a new order (migration 0030, src/shared/stop-order.ts). One row per stop / per day for the whole group;
 * any traveler may set or clear it, since it's reversible (no vote). Travelers only: userAuth refuses family
 * members, who see both only as their plan changing (worker/assets.ts). A new order marks triage dirty, so the
 * routine writes it into the day file with fresh times and directions (triage-backlog, step 3f).
 */
import { emptyOn, type Read, readOne } from "./reads";
import { z } from "zod";
import type { StopOutcome } from "../src/shared/api";
import { MAX_ORDERED_STOPS, type StopOrder } from "../src/shared/stop-order";
import { OUTCOME_KEY, STOP_KEY, STOP_OUTCOMES } from "../src/shared/stops";
import { all, markDirty, now, type Row } from "./db";
import { named, namedRows } from "./people";
import type { App } from "./env";
import { parse } from "./http";
import { log } from "./log";
import { pastDayLocked } from "./stop-edits";
import { tripData } from "./trip-context";

/**
 * Statements that carry Went / Skip over from one stop key to another, a block's places too (`<key>#<item>`), in two
 * steps through a "~" prefix so a swap (n2 ↔ n5) doesn't collide. Run every rename's `first` before any `second`.
 */
export function renameOutcomeStmts(db: D1Database, from: string, to: string): { first: D1PreparedStatement; second: D1PreparedStatement } {
  return {
    first: db.prepare("UPDATE stop_outcomes SET stop_key='~' || ? || substr(stop_key, ?) WHERE stop_key=? OR stop_key LIKE ? || '#%'").bind(to, from.length + 1, from, from),
    second: db.prepare("UPDATE stop_outcomes SET stop_key=substr(stop_key, 2) WHERE stop_key='~' || ? OR stop_key LIKE '~' || ? || '#%'").bind(to, to),
  };
}

const body = z
  .object({
    /** A stop, or a place inside a block (src/shared/stops.ts memberKey). */
    stop_key: z.string().regex(OUTCOME_KEY, "not a stop key"),
    /** null: not decided yet. */
    outcome: z.enum(STOP_OUTCOMES).nullable(),
  })
  .strict();

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const orderBody = z
  .object({
    date: z.string().regex(DATE, "not a date"),
    /** The day's stop keys in the new order; null puts the day back in the plan's order. */
    order: z.array(z.string().regex(STOP_KEY, "not a stop key")).min(2).max(MAX_ORDERED_STOPS).nullable(),
  })
  .strict()
  .refine((d) => !d.order || (d.order.every((k) => k.startsWith(`${d.date}~`)) && new Set(d.order).size === d.order.length), "order must be this day's stop keys, each once");

/** Triage wrote these orders into the day files. `set_at` is the order it read, so a newer drag isn't lost. */
export const appliedOrdersBody = z
  .array(
    z
      .object({
        date: z.string().regex(DATE),
        set_at: z.string().min(1).max(40),
        /** Stop keys that changed because the stop moved in the file (a stop with no ref is keyed by position): old → new. */
        renames: z.record(z.string().regex(STOP_KEY), z.string().regex(STOP_KEY)).optional(),
      })
      .strict(),
  )
  .max(60);

/** Orders still worth sending: not yet in a day file, or written there in the last two days (until the deploy that has them is everywhere). */
function liveOrderStmt(db: D1Database, where = "applied_at IS NULL OR applied_at > ?"): D1PreparedStatement {
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  return db.prepare(`SELECT date,stop_keys,set_by_id,set_at,applied_at FROM stop_orders WHERE ${where} ORDER BY date ASC`).bind(...(where.includes("?") ? [since] : []));
}
const orderOut = (r: Row): StopOrder => ({ ...(named(r, { set_by_id: "set_by" }) as unknown as StopOrder), stop_keys: JSON.parse(String(r.stop_keys)) as string[] });
const liveOrders = async (db: D1Database, where?: string): Promise<StopOrder[]> => (await liveOrderStmt(db, where).all<Row>()).results.map(orderOut);

/** For /api/triage/pending: orders triage hasn't written into the day files yet. */
export const pendingStopOrders = (db: D1Database) => liveOrders(db, "applied_at IS NULL");

/** For the family plan (worker/assets.ts). Throws on a database fault: the caller then serves the file's own order. */
export const servedStopOrders = (db: D1Database) => liveOrders(db);

/** Statements for a triage ack: mark each order applied (only if nobody moved a stop since) and carry outcomes over to renamed keys. */
export function appliedOrderStmts(db: D1Database, applied: z.infer<typeof appliedOrdersBody>, at: string): D1PreparedStatement[] {
  return applied.flatMap((a) => {
    const renames = Object.entries(a.renames ?? {}).filter(([from, to]) => from !== to);
    // Two steps, so a swap (n2 ↔ n5) doesn't collide.
    const steps = renames.map(([from, to]) => renameOutcomeStmts(db, from, to));
    return [db.prepare("UPDATE stop_orders SET applied_at=? WHERE date=? AND set_at=?").bind(at, a.date, a.set_at), ...steps.map((s) => s.first), ...steps.map((s) => s.second)];
  });
}

/** For /api/state. Fails soft, so a preview ahead of migration 0030 still loads. */
export const stopOrderRead = (db: D1Database): Read<{ stop_orders: StopOrder[] }> => ({
  stmts: [liveOrderStmt(db)],
  out: ([rows]) => ({ stop_orders: rows.map(orderOut) }),
  failed: emptyOn("stop_orders", { stop_orders: [] }),
});

/** For /api/state. Fails soft, so a preview ahead of migration 0029 still loads. */
export const stopOutcomeRead = (db: D1Database): Read<{ stop_outcomes: StopOutcome[] }> => ({
  stmts: [db.prepare("SELECT stop_key,outcome,set_by_id,set_at FROM stop_outcomes ORDER BY set_at ASC")],
  out: ([rows]) => ({ stop_outcomes: namedRows(rows, { set_by_id: "set_by" }) as unknown as StopOutcome[] }),
  failed: emptyOn("stop_outcomes", { stop_outcomes: [] }),
});
export const stopOutcomeState = (db: D1Database) => readOne(db, stopOutcomeRead(db));

/** Stops marked Went (optional ones family may see) and Skipped (stops family no longer see). Throws on a database fault. */
export async function stopKeysByOutcome(db: D1Database): Promise<{ done: Set<string>; skipped: Set<string> }> {
  const rows = await all<{ stop_key: string; outcome: string }>(db, "SELECT stop_key,outcome FROM stop_outcomes");
  const pick = (o: string) => new Set(rows.filter((r) => r.outcome === o).map((r) => r.stop_key));
  return { done: pick("done"), skipped: pick("skipped") };
}

/** The statement that marks a stop Went or Skipped for everyone, or (null) takes the mark off. */
export const outcomeStmt = (db: D1Database, key: string, outcome: StopOutcome["outcome"] | null, userId: string, at: string): D1PreparedStatement =>
  outcome === null
    ? db.prepare("DELETE FROM stop_outcomes WHERE stop_key=?").bind(key)
    : db
        .prepare(
          `INSERT INTO stop_outcomes (stop_key,outcome,set_by_id,set_at) VALUES (?,?,?,?)
         ON CONFLICT(stop_key) DO UPDATE SET outcome=excluded.outcome, set_by_id=excluded.set_by_id, set_at=excluded.set_at`,
        )
        .bind(key, outcome, userId, at);

export function registerStopRoutes(app: App) {
  app.put("/stops/outcome", async (c) => {
    const [d, bad] = await parse(c, body);
    if (bad) return bad;
    const db = tripData();
    if (d.outcome === null) {
      await outcomeStmt(db, d.stop_key, null, c.get("userId"), now()).run();
      return c.json({ ok: true });
    }
    const row: StopOutcome = { stop_key: d.stop_key, outcome: d.outcome, set_by: c.get("user"), set_by_id: c.get("userId"), set_at: now() };
    await outcomeStmt(db, row.stop_key, row.outcome, c.get("userId"), row.set_at).run();
    return c.json(row);
  });

  app.put("/stops/order", async (c) => {
    const [d, bad] = await parse(c, orderBody);
    if (bad) return bad;
    const locked = await pastDayLocked(c, d.date);
    if (locked) return locked;
    const db = tripData();
    if (d.order === null) {
      await db.prepare("DELETE FROM stop_orders WHERE date=?").bind(d.date).run();
      return c.json({ ok: true });
    }
    const row: StopOrder = { date: d.date, stop_keys: d.order, set_by: c.get("user"), set_by_id: c.get("userId"), set_at: now(), applied_at: null };
    await db
      .prepare(
        `INSERT INTO stop_orders (date,stop_keys,set_by_id,set_at,applied_at) VALUES (?,?,?,?,NULL)
         ON CONFLICT(date) DO UPDATE SET stop_keys=excluded.stop_keys, set_by_id=excluded.set_by_id, set_at=excluded.set_at, applied_at=NULL`,
      )
      .bind(row.date, JSON.stringify(row.stop_keys), c.get("userId"), row.set_at)
      .run();
    await markDirty(db);
    return c.json(row);
  });
}
