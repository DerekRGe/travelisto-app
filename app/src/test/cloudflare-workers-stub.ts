/**
 * Stands in for the `cloudflare:workers` module in the Node test projects (`unit`, `worker`), which import
 * worker/index.ts and so reach the Durable Object class `TripDatabase` (worker/trip-db/). Node has no such module;
 * the class is never instantiated there. The real module runs in the `trip-db` project, inside workerd.
 */
export class DurableObject {}
