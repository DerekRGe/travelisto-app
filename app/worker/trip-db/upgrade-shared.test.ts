/**
 * Roadmap H.15 (audit C10): a POPULATED shared database (D1) at an older schema upgrades to the current one with every row and value
 * kept. The upgrade is the real one: `applyD1Migrations` with wrangler's own reader of `migrations/` (`readD1Migrations`), which is what
 * `wrangler d1 migrations apply` does; it records each file in `d1_migrations` and applies only the files not recorded yet.
 *
 * The shared database applies every file, the trip ones too, but its copies of the trip tables stay empty since each trip got its own
 * database (worker/table-homes.ts), so the rows here are in the tables whose home is "shared". Two starting points:
 *  - 0054: accounts, sessions, memberships, invitations, grants, the trips index, the theme gallery, logs and limits exist; before the
 *    people renames (0055-0061, applied here to the empty trip tables) and before every later shared file (catalogue 0064, trip creation
 *    0067, booking token 0068, gallery owner 0069, agent runs 0070, logs per trip 0075).
 *  - 0073: the shared database before batch phase-h-2 (catalogue and agent runs populated too), then 0074-0076.
 * No shared-database migration renames or rebuilds a shared table, so every value stays under its own name; a column a later file
 * added takes its declared default.
 */
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { homeOf } from "../table-homes";
import { type Column, defaultValue, insertFor, type Overrides, parentsFirst, type Row, rowsFor, upTo } from "./test-upgrade-rows";

const CONSTRAINED: Overrides = {
  "trip_members.trip_id": (r) => `trips.id.${r}`,
  "trip_members.user_id": (r) => `user.id.${r}`,
  "trip_members.role": (r) => (r === 1 ? "owner" : "follower"),
  "invitations.trip_id": (r) => `trips.id.${r}`,
  "invitations.role": (r) => (r === 1 ? "traveler" : "follower"),
  "account_grants.user_id": (r) => `user.id.${r}`,
  "account_grants.grant": (r) => (r === 1 ? "trips.create" : "platform.admin"),
  "session.userId": (r) => `user.id.${r}`,
  "account.userId": (r) => `user.id.${r}`,
  "trips.status": (r) => (r === 1 ? "live" : "pending_address"),
};
const PARENTS = ["trips", "user"];

const db = () => env.DB;
async function sharedTables(): Promise<string[]> {
  const { results } = await db().prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all<{ name: string }>();
  return results.map((r) => r.name).filter((n) => homeOf(n) === "shared");
}
const columnsOf = async (t: string) => (await db().prepare(`PRAGMA table_info("${t}")`).all<Column>()).results;
const rowsOf = async (t: string) => (await db().prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all<Row>()).results;

async function seed(): Promise<Record<string, Row[]>> {
  const tables = await sharedTables();
  for (const t of parentsFirst(tables, PARENTS)) {
    const rows = rowsFor(t, await columnsOf(t), CONSTRAINED);
    await db().batch(rows.map((row) => insertFor(t, row)).map(({ sql, binds }) => db().prepare(sql).bind(...binds)));
  }
  const before: Record<string, Row[]> = {};
  for (const t of tables) before[t] = await rowsOf(t);
  return before;
}

async function compare(before: Record<string, Row[]>): Promise<{ where: string; expected: unknown; actual: unknown }[]> {
  const out: { where: string; expected: unknown; actual: unknown }[] = [];
  const now = await sharedTables();
  for (const [t, rows] of Object.entries(before)) {
    if (!now.includes(t)) {
      out.push({ where: t, expected: "table", actual: "gone" });
      continue;
    }
    const cols = await columnsOf(t);
    const after = await rowsOf(t);
    if (after.length !== rows.length) out.push({ where: `${t} rows`, expected: rows.length, actual: after.length });
    rows.forEach((old, i) => {
      const got = after[i] ?? {};
      for (const [col, value] of Object.entries(old)) if (got[col] !== value) out.push({ where: `${t}[${i + 1}].${col}`, expected: value, actual: got[col] });
      for (const c of cols) if (!(c.name in old) && got[c.name] !== defaultValue(c.dflt_value)) out.push({ where: `${t}[${i + 1}].${c.name} (added)`, expected: defaultValue(c.dflt_value), actual: got[c.name] });
    });
  }
  return out;
}

const applied = async () => (await db().prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>()).results.map((r) => r.name);

/** Each test starts from an empty database (this file's storage persists from one test to the next): every table dropped, children first. */
async function emptyDatabase() {
  for (let pass = 0; pass < 5; pass++) {
    const { results } = await db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string }>();
    if (!results.length) return;
    for (const { name } of results) await db().prepare(`DROP TABLE "${name}"`).run().catch(() => undefined); // a parent whose children still have rows waits for the next pass
  }
  throw new Error("could not empty the test database");
}

describe("a populated shared database upgrades to the current schema (H.15)", () => {
  beforeEach(emptyDatabase);
  it("from 0054: accounts, memberships, invitations, grants, trips, looks and logs keep every row and value through every later file", async () => {
    await applyD1Migrations(db(), upTo(env.D1_MIGRATIONS, "0054"));
    const before = await seed();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["trips", "themes", "user", "session", "account", "trip_members", "invitations", "account_grants", "log_lines", "log_rollup"]));
    await applyD1Migrations(db(), env.D1_MIGRATIONS);
    expect(await applied()).toEqual(env.D1_MIGRATIONS.map((m) => m.name));
    expect(await compare(before)).toEqual([]);
    // Added since 0054 and checked by name: a trip from before 0067 is live; a log line from before 0075 is the platform's (no trip).
    expect((await rowsOf("trips")).map((r) => r.status)).toEqual(["live", "live"]);
    expect((await rowsOf("log_lines")).map((r) => r.trip_id)).toEqual([null, null]);
    expect(await rowsOf("log_rollup")).toEqual(before.log_rollup); // kept as read-only history beside log_rollup_trip
    expect(await rowsOf("log_rollup_trip")).toEqual([]);
  });

  it("from 0073 (before batch phase-h-2): the catalogue, agent runs and everything above keep every row and value through every later file", async () => {
    await applyD1Migrations(db(), upTo(env.D1_MIGRATIONS, "0073"));
    const before = await seed();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(["catalog_places", "catalog_photos", "catalog_place_photos", "agent_runs", "platform_meta"]));
    await applyD1Migrations(db(), env.D1_MIGRATIONS);
    expect((await applied()).filter((n) => n > "0073")).toEqual(env.D1_MIGRATIONS.filter((m) => m.name > "0073").map((m) => m.name));
    // One value is changed on purpose: 0077 empties every booking token so it is made again as `<label>-<6>` (roadmap U.8).
    const changed = await compare(before);
    expect(changed.filter((c) => !/^trips\[\d+\]\.booking_token$/.test(c.where))).toEqual([]);
    expect((await rowsOf("trips")).map((r) => r.booking_token)).toEqual([null, null]);
  });
});
