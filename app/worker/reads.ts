/**
 * Several parts of one answer, read from a database in ONE call. A batch is one round trip to the trip's Durable Object and one
 * transaction, so the parts are from the same moment. Each part says what it reads and what it makes of the rows, and keeps its own
 * rule for a failure: one unreadable table empties one part, not the answer.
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

/**
 * Reads only: a statement may run twice when the batch fails. The parts that must be there (no `failed`) are then read as one batch still,
 * so lists that belong together (active and closed bookings) stay from one moment; each part with a stand-in is read by itself.
 */
export async function readTogether<P extends Record<string, Read<unknown>>>(db: D1Database, parts: P): Promise<{ [K in keyof P]: P[K] extends Read<infer T> ? T : never }> {
  const list = Object.entries(parts);
  const read = async (some: typeof list): Promise<Map<string, Rows[]>> => {
    const stmts = some.flatMap(([, p]) => p.stmts);
    const rows = stmts.length ? await rowsOf(db, stmts) : [];
    let from = 0;
    return new Map(some.map(([name, p]) => [name, rows.slice(from, (from += p.stmts.length))]));
  };
  let split: unknown;
  let rows = await read(list).catch((e) => ((split = e), null));
  if (!rows) rows = await read(list.filter(([, p]) => !p.failed));
  const known = rows;
  let stoodIn = false;
  const done = await Promise.all(
    list.map(async (entry) => {
      const [name, p] = entry;
      try {
        return [name, p.out((known.get(name) ?? (await read([entry])).get(name))!)];
      } catch (e) {
        if (!p.failed) throw e;
        stoodIn = true;
        return [name, p.failed(e)];
      }
    }),
  );
  // Nothing was wrong the second time: a passing fault, or a batch that can no longer be sent. The second would cost every request, so it is said.
  if (split !== undefined && !stoodIn) log.warn("db.batch_split", { parts: list.length }, { err: split });
  return Object.fromEntries(done);
}

/** One part by itself. */
export const readOne = async <T>(db: D1Database, part: Read<T>): Promise<T> => (await readTogether(db, { part })).part as T;
