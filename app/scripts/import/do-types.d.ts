// The Cloudflare runtime types the Worker project loads (@cloudflare/workers-types) are not loaded for scripts. The importer reuses
// worker/trip-db/people.ts (the one conversion of names to account ids), which names a few of them in a type position only. These
// are the smallest stand-ins that make it type-check here; nothing at run time depends on them.
interface SqlStorageCursor<T = Record<string, unknown>> {
  readonly columnNames: string[];
  readonly rowsRead: number;
  readonly rowsWritten: number;
  toArray(): T[];
  one(): T;
  raw<U extends unknown[] = unknown[]>(): IterableIterator<U>;
}
interface SqlStorage {
  exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
  readonly databaseSize: number;
}
interface DurableObjectStorage {
  sql: SqlStorage;
  transactionSync<T>(closure: () => T): T;
  deleteAll(): Promise<void>;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
}
type D1Database = object;
