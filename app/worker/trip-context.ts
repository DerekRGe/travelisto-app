/**
 * The trip a piece of Worker code is running for. One isolate serves many trips at once, so the current trip is
 * never a module-level value: each request, cron tick and email runs inside an AsyncLocalStorage scope, and
 * `tripSettings()` (src/shared/trip-settings.ts) reads the scope. Shared code in src/shared works unchanged in the
 * Worker and in the browser, where one trip is installed once at boot.
 *
 * Importing this module registers the scope reader; the Worker entry imports it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Theme } from "../src/shared/theme";
import type { IconSource } from "../src/shared/trip-icon";
import { setScopedDevToday } from "../src/shared/dev-clock";
import { setScopedSettings, type TripSettings } from "../src/shared/trip-settings";
import { setTripIdReader } from "./log";
import { tripDb, type TripDbEnv } from "./trip-db/remote-d1";

export interface TripContext {
  id: string;
  hostname: string;
  /** `https://<hostname>` for a cron tick or email; the request's own origin for a request (set by the caller). */
  origin: string;
  settings: TripSettings;
  /** The trip's look (src/shared/theme.ts): the neutral default when it has none or its stored theme is invalid. */
  theme: Theme;
  /** Its life (roadmap U.5c, worker/trip-life.ts): "archived" is read-only. Missing: active. A trip being deleted is never served. */
  life?: "active" | "archived";
  /** Days after its last date it is archived (null: the platform default), and when it was last restored. */
  archiveAfterDays?: number | null;
  restoredAt?: string | null;
  /** The day its storage was last counted for the usage dashboard (roadmap U.5d), when the tick read it. */
  storageCountedOn?: string | null;
  /** Its own icon (roadmap 5.13, worker/trip-icon.ts), stored in its files; missing: the seal tile drawn from its look. */
  icon?: { id: string; source: IconSource };
}

interface Scope {
  trip: TripContext;
  /**
   * This trip's database (its Durable Object, `trips.id` is the object's name), D1-shaped. Opened on first use: a request
   * that is refused before it reads trip data (not a member, not signed in) never addresses the Durable Object at all.
   */
  data: () => D1Database;
  /** Things loaded once for this request, tick or email (the trip's members: worker/accounts.ts). Never outlives the scope. */
  loaded: Map<string, { promise: Promise<unknown>; value?: unknown; done: boolean }>;
  /** Something in this request, tick or email gave the trip waiting work (`markDirty`): the request wakes the routine (roadmap 5.15). */
  waiting?: boolean;
  /** The local preview's chosen day for THIS request (worker/dev-routes.ts); null: the real one. Never shared between overlapping requests. */
  devDay?: string | null;
}
const als = new AsyncLocalStorage<Scope>();
setScopedSettings(() => als.getStore()?.trip.settings);
setScopedDevToday(() => {
  const s = als.getStore();
  return s ? (s.devDay ?? null) : undefined;
});
setTripIdReader(() => als.getStore()?.trip.id); // every log line carries the trip it was written for (worker/log.ts)

/**
 * Run `fn`, and everything it awaits, as this trip: with its settings and its database. The database is the
 * Durable Object named by the trip's id, never derived from the hostname.
 */
export const runWithTrip = <T>(env: TripDbEnv, trip: TripContext, fn: () => T): T => {
  let data: D1Database | undefined;
  return als.run({ trip, data: () => (data ??= tripDb(env, trip.id)), loaded: new Map() }, fn);
};

/**
 * THIS trip's database: everything a table list of kind "trip" (worker/table-homes.ts) holds. One RPC per statement,
 * one per batch. Throws outside a trip's scope (a request, a cron tick for a trip, an email); the platform's shared
 * tables are `env.DB`.
 */
export function tripData(): D1Database {
  const s = als.getStore();
  if (!s) throw new Error("No trip is in scope: trip data is read inside a request, a cron tick or an email for one trip (worker/trip-context.ts).");
  return s.data();
}

/** `markDirty` says the trip now has waiting work; the request's end reads it with `gaveWaitingWork` and wakes the routine. */
export const noteWaitingWork = () => {
  const s = als.getStore();
  if (s) s.waiting = true;
};
export const gaveWaitingWork = (): boolean => als.getStore()?.waiting === true;

/** Sets the chosen day for the request being served (the developer panel, worker/dev-routes.ts). Nothing outside a scope. */
export const setRequestDevDay = (day: string | null): void => {
  const s = als.getStore();
  if (s) s.devDay = day;
};

/** The current trip's id (`trips.id`), or undefined outside a trip's scope. */
export const currentTripId = (): string | undefined => als.getStore()?.trip.id;

/** The address people reach the current trip at: for links in invites and notification emails. */
export const currentOrigin = (): string | undefined => als.getStore()?.trip.origin;

/** The whole trip context of this request (settings, theme, hostname), or undefined outside a trip scope. */
export const currentTrip = (): TripContext | undefined => als.getStore()?.trip;

/**
 * Load something once per scope (a request, a cron tick for one trip, an email). Concurrent callers share one load; the
 * value is read synchronously afterwards with `loadedValue`. A scope ends with its request, so nothing survives a change
 * made by another request (a member removed is gone on the next one). `forget` after this scope's own write.
 */
export function loadOnce<T>(key: string, make: () => Promise<T>): Promise<T> {
  const s = als.getStore();
  if (!s) throw new Error("No trip is in scope (worker/trip-context.ts).");
  let e = s.loaded.get(key);
  if (!e) {
    const entry: { promise: Promise<unknown>; value?: unknown; done: boolean } = { done: false, promise: Promise.resolve() };
    entry.promise = make().then(
      (v) => {
        entry.value = v;
        entry.done = true;
        return v;
      },
      (err) => {
        s.loaded.delete(key); // a failed load is tried again, never remembered
        throw err;
      },
    );
    s.loaded.set(key, entry);
    e = entry;
  }
  return e.promise as Promise<T>;
}

/** What `loadOnce(key)` loaded in this scope, or undefined if it has not finished. */
export const loadedValue = <T>(key: string): T | undefined => {
  const e = als.getStore()?.loaded.get(key);
  return e?.done ? (e.value as T) : undefined;
};

/** Drop a loaded value (after this scope changed it), so the next `loadOnce` reads it again. */
export const forgetLoaded = (key: string) => void als.getStore()?.loaded.delete(key);
