/**
 * One trip's database: a SQLite-backed Durable Object, addressed by `idFromName(tripId)` (the trip's `trips.id`).
 *
 * It upgrades itself when opened (migrate.ts): nothing is served until every pending migration ran. A migration
 * that fails does NOT hang or crash-loop the object: the failure is logged (`db.migration_failed`) and kept, and
 * every later call answers with that error, so the caller gets a clear message instead of a timeout. The
 * database stays at the last good file. A fixed deploy replaces the object, which opens again and carries on.
 *
 * The RPC surface is of two kinds. `stmt*` are what the D1-shaped handle (remote-d1.ts) calls: one RPC per
 * statement and one per batch. The housekeeping methods (`schemaVersion`, `stats`, `exportPage`, `importData`,
 * `destroy`) are what task 1.7 builds on (use them through `tripAdmin`); there are no HTTP routes for them yet.
 *
 * The behaviour itself lives in TripDbCore (core.ts), which has no Durable Object dependency so the Node test
 * harness can run the same code. This class only gives it the object's storage and identity. Methods are public
 * because RPC only reaches public methods; nothing here is reachable except through the Worker's own binding.
 */
import { DurableObject } from "cloudflare:workers";
import type { ExportCursor2, ImportRow } from "./admin-ops";
import { TripDbCore, type Wire } from "./core";
import type { DumpChunk, ExportCursor } from "./dump";
import { type Migration, MIGRATIONS } from "./migrations";
import type { RosterEntry } from "./people";

export type { Wire } from "./core";

export class TripDatabase extends DurableObject {
  readonly #core: TripDbCore;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#core = new TripDbCore(ctx.storage, () => ctx.id.name, () => this.migrations(), {
      getCurrentBookmark: () => ctx.storage.getCurrentBookmark(),
      getBookmarkForTime: (ms) => ctx.storage.getBookmarkForTime(ms),
      // The restore takes effect when the object restarts: answer first, then restart (docs/hosting/trip-database.md).
      restore: async (bookmark) => {
        const undo = await ctx.storage.onNextSessionRestoreBookmark(bookmark);
        ctx.waitUntil(new Promise<void>((r) => setTimeout(r, 100)).then(() => ctx.abort("point-in-time restore")));
        return undo;
      },
    });
    // blockConcurrencyWhile: no request runs until the migrations finished (they are synchronous, so this is quick).
    ctx.blockConcurrencyWhile(async () => {
      this.#core.open();
    });
  }

  /** The migrations this database applies. A subclass overrides it (tests do). */
  migrations(): readonly Migration[] {
    return MIGRATIONS;
  }

  stmtAll(w: Wire) {
    return this.#core.stmtAll(w);
  }
  stmtFirst(w: Wire, column?: string) {
    return this.#core.stmtFirst(w, column);
  }
  stmtRaw(w: Wire) {
    return this.#core.stmtRaw(w);
  }
  /** One RPC, one transaction: all statements or none. */
  stmtBatch(ws: Wire[]) {
    return this.#core.stmtBatch(ws);
  }
  stmtExec(sql: string) {
    return this.#core.stmtExec(sql);
  }

  /** Which groups of person columns still hold names (worker/trip-db/people.ts), and which are converted. */
  peopleStatus() {
    return this.#core.peopleStatus();
  }
  /** Convert pending person columns from names to ids, all in one transaction. The Worker calls this with the roster. */
  peopleBackfill(roster: RosterEntry[], opts: { all?: boolean } = {}) {
    return this.#core.peopleBackfill(roster, opts);
  }
  /** The placeholder people trip data still names. */
  placeholders() {
    return this.#core.placeholders();
  }
  /** Fold one person id into another everywhere (an owner resolving a placeholder). */
  reassignPerson(from: string, to: string) {
    return this.#core.reassignPerson(from, to);
  }

  /** What this database has applied. Also the cheap "is it open and healthy" call: it fails if migration failed. */
  schemaVersion() {
    return this.#core.schemaVersion();
  }
  /** Row count per data table, and the database's size (`sql.databaseSize`, bytes). */
  stats() {
    return this.#core.stats();
  }
  /** One page of the export (dump.ts); loop with `next` until it is null. */
  exportPage(cursor: ExportCursor | null = null, maxBytes?: number) {
    return this.#core.exportPage(cursor, maxBytes);
  }
  /**
   * Load chunks, in one transaction. `reset: true` first empties every data table, so the import replaces what
   * the migrations seeded; send it on the first call of an import only. Each call is atomic, the whole import is not.
   */
  importData(chunks: DumpChunk[], opts: { reset?: boolean } = {}) {
    return this.#core.importData(chunks, opts);
  }
  /**
   * Delete this trip's database. Needs the trip's id as `confirmTripId`, and the object knows its own id only when
   * it was addressed `idFromName(tripId)`; any other id (or none) is refused. Afterwards the object is empty; its
   * next use runs the migrations again. Removing the trip from the shared index is the caller's job.
   */
  destroy(confirmTripId: string) {
    return this.#core.destroy(confirmTripId);
  }

  // ---- operator tools (roadmap 1.7; worker/admin-trip-db.ts is the only caller) ----
  exportBegin() {
    return this.#core.exportBegin();
  }
  exportRows(token: string, cursor: ExportCursor2 | null, maxBytes?: number) {
    return this.#core.exportRows(token, cursor, maxBytes);
  }
  exportEnd(token: string) {
    return this.#core.exportEnd(token);
  }
  exportAbort(token: string) {
    return this.#core.exportAbort(token);
  }
  importBegin() {
    return this.#core.importBegin();
  }
  importRows(rows: ImportRow[]) {
    return this.#core.importRows(rows);
  }
  importCommit(expected: Record<string, number>) {
    return this.#core.importCommit(expected);
  }
  importAbort() {
    return this.#core.importAbort();
  }
  query(sql: string, maxRows?: number, maxBytes?: number) {
    return this.#core.query(sql, maxRows, maxBytes);
  }
  bookmark(atMs?: number) {
    return this.#core.bookmark(atMs);
  }
  restore(bookmark: string, confirmTripId: string) {
    return this.#core.restore(bookmark, confirmTripId);
  }
}
