/**
 * Several parts of one answer, read from a database in ONE call. A batch is one round trip to the trip's Durable Object and one
 * transaction, so the parts are from the same moment. Each part says what it reads and what it makes of the rows, and keeps its own
 * rule for a failure: when the batch fails, every part is read by itself, so one missing table empties one part and not the answer.
 */
import { log } from "./log";

type Rows = Record<string, unknown>[];
export interface Read<T> {
  stmts: D1PreparedStatement[];
  /** One list of rows per statement, in order. */
  out: (rows: Rows[]) => T;
  /** What stands in for this part when it cannot be read. Left out: the error is passed on. */
  failed?: (e: unknown) => T;
}

/** A part that is empty when it cannot be read, with a line in the log saying which. */
export const emptyOn =
  <T>(part: NonNullable<Parameters<typeof log.warn<"db.read_degraded">>[1]>["part"], empty: T) =>
  (e: unknown): T => {
    log.warn("db.read_degraded", { part }, { err: e });
    return empty;
  };

const rowsOf = async (db: D1Database, stmts: D1PreparedStatement[]) => (await db.batch<Record<string, unknown>>(stmts)).map((r) => r.results ?? []);

/** Reads only: a statement may run twice when the batch fails. */
export async function readTogether<P extends Record<string, Read<unknown>>>(db: D1Database, parts: P): Promise<{ [K in keyof P]: P[K] extends Read<infer T> ? T : never }> {
  const list = Object.entries(parts);
  const rows = await rowsOf(db, list.flatMap(([, p]) => p.stmts)).catch(() => null);
  let from = 0;
  const done = await Promise.all(
    list.map(async ([name, p]) => {
      const mine = rows?.slice(from, (from += p.stmts.length));
      try {
        return [name, p.out(mine ?? (p.stmts.length ? await rowsOf(db, p.stmts) : []))];
      } catch (e) {
        if (!p.failed) throw e;
        return [name, p.failed(e)];
      }
    }),
  );
  return Object.fromEntries(done);
}

/** One part by itself. */
export const readOne = async <T>(db: D1Database, part: Read<T>): Promise<T> => (await readTogether(db, { part })).part as T;
