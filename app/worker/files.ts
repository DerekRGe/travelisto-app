/**
 * Files in R2: ONE bucket for the whole engine, and every key is prefixed with whose it is, so one trip cannot read
 * another's file by its key (docs/development/architecture.md §3):
 *
 *   trips/<tripId>/<key>   a trip's own files: tickets, journal photos, the plan's pictures
 *   shared/<key>           what belongs to no trip: the cache of link-preview pictures
 *
 * Code never touches `env.FILES` directly. `tripFiles(env)` is the current trip's slice (the trip is the one in
 * scope, worker/trip-context.ts), `sharedFiles(env)` the shared one. Keys given to and read back from a store are
 * LOGICAL (`journal/p1/ph1`, `img/x-t.webp`): the prefix is added and removed here, so the database rows, the
 * pending-deletion queue and the routes never carry it, and a key written for one trip can never name another's file.
 */
import type { Env } from "./env";
import { currentTripId } from "./trip-context";

type PutValue = Parameters<R2Bucket["put"]>[1];

export interface FileStore {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: PutValue, options?: R2PutOptions): Promise<R2Object | null>;
  head(key: string): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  /** One page of the keys under `prefix`, returned without this store's own prefix. */
  list(options?: { prefix?: string; cursor?: string }): Promise<{ objects: { key: string; size: number }[]; truncated: boolean; cursor?: string }>;
}

/** An environment that may hold the bucket: for modules that only pass it on to the functions here (the guard in worker/admin-ops.test.ts). */
export type FilesEnv = Pick<Env, "FILES">;

/** Is the bucket bound? (Local dev and tests without R2 answer 503 "File storage isn't set up yet".) */
export const hasFiles = (env: Pick<Env, "FILES">): boolean => Boolean(env.FILES);

/** The R2 prefix of a trip's files. A trip id is `[a-z0-9-]+` (worker/trips.ts), so one id is never a prefix of another's. */
export const tripPrefix = (tripId: string) => `trips/${tripId}/`;
export const SHARED_PREFIX = "shared/";

function scoped(bucket: R2Bucket, prefix: string): FileStore {
  return {
    get: (key) => bucket.get(prefix + key),
    put: (key, value, options) => bucket.put(prefix + key, value, options),
    head: (key) => bucket.head(prefix + key),
    delete: (key) => bucket.delete(prefix + key),
    list: async (options) => {
      const page = await bucket.list({ prefix: prefix + (options?.prefix ?? ""), cursor: options?.cursor });
      return { objects: page.objects.map((o) => ({ key: o.key.slice(prefix.length), size: o.size })), truncated: page.truncated, cursor: page.truncated ? page.cursor : undefined };
    },
  };
}

/** The current trip's files. Throws when no bucket is bound (check `hasFiles` first) or outside a trip's scope. */
export function tripFiles(env: Pick<Env, "FILES">): FileStore {
  const id = currentTripId();
  if (!id) throw new Error("No trip is in scope: a trip's files are reached inside a request, a cron tick or an email for one trip.");
  if (!env.FILES) throw new Error("File storage isn't set up");
  return scoped(env.FILES, tripPrefix(id));
}

/** A named trip's files, for the operator's routes, which address a trip that is not the request's (worker/admin-files.ts). */
export function filesOfTrip(env: Pick<Env, "FILES">, tripId: string): FileStore {
  if (!env.FILES) throw new Error("File storage isn't set up");
  return scoped(env.FILES, tripPrefix(tripId));
}

/** Files that belong to no trip. */
export function sharedFiles(env: Pick<Env, "FILES">): FileStore {
  if (!env.FILES) throw new Error("File storage isn't set up");
  return scoped(env.FILES, SHARED_PREFIX);
}
