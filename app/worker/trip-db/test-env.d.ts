// The bindings of the trip-db test Worker (wrangler.test.jsonc), for `cloudflare:test` and `cloudflare:workers`.
declare namespace Cloudflare {
  interface Env {
    TRIP_DB: DurableObjectNamespace<import("./trip-database").TripDatabase>;
    TRIP_DB_TOGGLE: DurableObjectNamespace<import("./test-entry").TripDatabaseToggle>;
    SCRATCH: DurableObjectNamespace<import("./test-entry").Scratch>;
    REFERENCE_DB: D1Database;
    DB: D1Database;
    FILES: R2Bucket;
    D1_MIGRATIONS: import("@cloudflare/vitest-plugin").D1Migration[];
  }
}
