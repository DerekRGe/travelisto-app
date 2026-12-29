/**
 * The test Worker's entry (wrangler.test.jsonc): the REAL Worker (worker/index.ts, so `SELF.fetch` and `SELF.scheduled`
 * run it with its real routes and the real TripDatabase), plus the doubles the database tests need.
 */
import { DurableObject } from "cloudflare:workers";
import worker from "../index";
import { MIGRATIONS, type Migration } from "./migrations";
import { TripDatabase } from "./trip-database";

export { TripDatabase };

/** A migration that fails, after good ones. Used from the toggle class below. */
export const BROKEN: Migration = {
  name: "0999_broken.sql",
  sql: "CREATE TABLE half_done (x INTEGER);\nINSERT INTO half_done VALUES (1);\nINSERT INTO no_such_table VALUES (1);",
};

/**
 * A TripDatabase whose migration list is the real one plus BROKEN until the object's own storage says "fixed",
 * which stands in for deploying a corrected migration: set the flag, evict, and the next open applies it.
 */
export class TripDatabaseToggle extends TripDatabase {
  override migrations(): readonly Migration[] {
    const fixed = this.ctx.storage.kv.get("fixed") === true;
    return fixed ? [...MIGRATIONS, { name: BROKEN.name, sql: "CREATE TABLE half_done (x INTEGER);" }] : [...MIGRATIONS, BROKEN];
  }
}

/** An object with no migrations, for probing and for handing the runner a subset. */
export class Scratch extends DurableObject {}

export default worker;
