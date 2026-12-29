/**
 * `tripDb(env, tripId)`: a D1-shaped handle to one trip's Durable Object, for the rest of the Worker.
 *
 * Every `all/first/run/raw` is ONE RPC to the object, and every `batch()` is ONE RPC carrying all its statements
 * (so it stays all-or-nothing under `transactionSync`). Nothing in `worker/*.ts` has to change to use it: they take
 * a `D1Database`, and this is one. A SQL error rejects with a plain `Error` carrying SQLite's message
 * ("UNIQUE constraint failed: family_members.invitee_email"), the text the app's `String(e)` checks read.
 *
 * Type story: `RemoteD1` implements the part of `D1Database` the app calls (prepare, bind, all, first, run, raw,
 * batch, exec). It leaves out `withSession` and `dump`, which nothing calls, so it is not structurally a
 * `D1Database`; the single `as unknown as D1Database` in `tripDb()` below is the one cast. Everything downstream
 * is checked against the real D1 type, so code using a method the handle lacks still fails to compile.
 *
 * `tripAdmin(env, tripId)` is the same for the housekeeping calls (schema version, stats, export, import, destroy).
 */
import { misplacedTable } from "../table-homes";
import type { BookmarkResult, ExportCursor2, ExportRowsPage, ImportRow, QueryResult } from "./admin-ops";
import type { ExportCursor, ExportPage } from "./dump";
import { checkBinds, type D1ResultShape } from "./local-d1";
import { ensurePeople, isPeoplePending } from "./people-sync";
import { unwrap } from "./result";
import type { TripDatabase, Wire } from "./trip-database";

export type TripStub = DurableObjectStub<TripDatabase>;
/** The slice of `Env` this module needs. `Env` gets the same field when requests are wired to it. */
export interface TripDbEnv {
  TRIP_DB: DurableObjectNamespace<TripDatabase>;
  /** The shared database, where the roster is: when present, a trip whose person columns still hold names is converted the first time it is used (worker/trip-db/people-sync.ts). */
  DB?: D1Database;
}

/** The trip's Durable Object (idFromName(tripId)). Prefer `tripDb` and `tripAdmin`. */
export function tripStub(env: TripDbEnv, tripId: string): TripStub {
  return env.TRIP_DB.get(env.TRIP_DB.idFromName(tripId));
}

/** Run an RPC; when the object says its person columns still hold names, convert them with the roster (once) and run it again. */
async function gated<R>(gate: PeopleGate | undefined, call: () => Promise<R>): Promise<R> {
  try {
    return await call();
  } catch (e) {
    if (!gate || !isPeoplePending(e)) throw e;
    await ensurePeople(gate.env, gate.tripId, gate.stub);
    return call();
  }
}
export interface PeopleGate {
  env: TripDbEnv;
  tripId: string;
  stub: TripStub;
}

export class RemoteStatement {
  constructor(
    readonly stub: TripStub,
    readonly query: string,
    readonly params: unknown[] = [],
    readonly gate?: PeopleGate,
  ) {}
  /** Throws on `undefined`, stores booleans as 0/1, like D1 (and at bind time, like D1). */
  bind(...values: unknown[]) {
    return new RemoteStatement(this.stub, this.query, checkBinds(values), this.gate);
  }
  get wire(): Wire {
    return { sql: this.query, binds: this.params };
  }
  async all<T = Record<string, unknown>>() {
    return (await gated(this.gate, async () => unwrap(await this.stub.stmtAll(this.wire)))) as unknown as D1ResultShape<T>;
  }
  async run() {
    return (await gated(this.gate, async () => unwrap(await this.stub.stmtAll(this.wire)))) as D1ResultShape;
  }
  async first<T = Record<string, unknown>>(column?: string) {
    return (await gated(this.gate, async () => unwrap(await this.stub.stmtFirst(this.wire, column)))) as T | null;
  }
  async raw<T = unknown[]>() {
    return (await gated(this.gate, async () => unwrap(await this.stub.stmtRaw(this.wire)))) as T[];
  }
}

/** Statements already checked, by text: a statement is checked once per isolate, not once per call. */
const checked = new Map<string, true>();

/**
 * A trip database also holds (empty) copies of the shared tables, because old migration files are applied there too
 * (worker/table-homes.ts), so a statement against a SHARED table would run without error and write to the wrong
 * place. Refuse it by name instead, with the way out.
 */
function assertTripStatement(query: string) {
  if (checked.has(query)) return;
  const t = misplacedTable(query, "trip");
  if (t) throw new Error(`Table ${t} lives in the shared database, not in a trip's own: use env.DB for it (worker/table-homes.ts).`);
  if (checked.size >= 2000) checked.clear();
  checked.set(query, true);
}

export class RemoteD1 {
  constructor(
    readonly stub: TripStub,
    readonly gate?: PeopleGate,
  ) {}
  prepare(query: string) {
    assertTripStatement(query);
    return new RemoteStatement(this.stub, query, [], this.gate);
  }
  async batch(statements: RemoteStatement[]) {
    return (await gated(this.gate, async () => unwrap(await this.stub.stmtBatch(statements.map((s) => s.wire))))) as D1ResultShape[];
  }
  async exec(query: string) {
    return gated(this.gate, async () => unwrap(await this.stub.stmtExec(query)));
  }
}

export function tripDb(env: TripDbEnv, tripId: string): D1Database {
  const stub = tripStub(env, tripId);
  return new RemoteD1(stub, env.DB ? { env, tripId, stub } : undefined) as unknown as D1Database;
}

/** The housekeeping calls on one trip's database, unwrapped: they resolve with the value or reject with an Error. */
export function tripAdmin(env: TripDbEnv, tripId: string) {
  const stub = tripStub(env, tripId);
  const gate: PeopleGate | undefined = env.DB ? { env, tripId, stub } : undefined;
  const g = <R,>(call: () => Promise<R>) => gated(gate, call);
  return {
    schemaVersion: async () => g(async () => unwrap(await stub.schemaVersion())),
    placeholders: async () => g(async () => unwrap(await stub.placeholders())),
    reassignPerson: async (from: string, to: string) => g(async () => unwrap(await stub.reassignPerson(from, to))),
    stats: async () => g(async () => unwrap(await stub.stats())),
    // `as ExportPage`: RPC's type mapping widens the row values to `unknown`; the shape is dump.ts's own.
    exportPage: async (cursor: ExportCursor | null = null, maxBytes?: number) => (await g(async () => unwrap(await stub.exportPage(cursor, maxBytes)))) as ExportPage,
    importData: async (...args: Parameters<TripStub["importData"]>) => g(async () => unwrap(await stub.importData(...args))),
    destroy: async (confirmTripId: string) => unwrap(await stub.destroy(confirmTripId)),
    // Operator tools (roadmap 1.7). The streaming wrappers are export-stream.ts and import-stream.ts.
    exportBegin: async () => g(async () => unwrap(await stub.exportBegin())),
    exportRows: async (token: string, cursor: ExportCursor2 | null, maxBytes?: number) => (await g(async () => unwrap(await stub.exportRows(token, cursor, maxBytes)))) as ExportRowsPage,
    exportEnd: async (token: string) => g(async () => unwrap(await stub.exportEnd(token))),
    exportAbort: async (token: string) => g(async () => unwrap(await stub.exportAbort(token))),
    importBegin: async () => g(async () => unwrap(await stub.importBegin())),
    importRows: async (rows: ImportRow[]) => g(async () => unwrap(await stub.importRows(rows))),
    importCommit: async (expected: Record<string, number>) => g(async () => unwrap(await stub.importCommit(expected))),
    importAbort: async () => g(async () => unwrap(await stub.importAbort())),
    query: async (sql: string, maxRows?: number, maxBytes?: number) => (await g(async () => unwrap(await stub.query(sql, maxRows, maxBytes)))) as QueryResult,
    bookmark: async (atMs?: number) => (await g(async () => unwrap(await stub.bookmark(atMs)))) as BookmarkResult,
    restore: async (bookmark: string, confirmTripId: string) => g(async () => unwrap(await stub.restore(bookmark, confirmTripId))),
  };
}

/** The housekeeping handle of one trip's database. */
export type TripAdmin = ReturnType<typeof tripAdmin>;
