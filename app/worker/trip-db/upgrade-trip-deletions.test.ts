/**
 * Roadmap Q.2: migration 0088 (the deletion fence) over a POPULATED shared database at 0086, the schema the deployed engine has before
 * phase Q: one delete under way (export stage, a list cursor, a live lease) and one finished. The upgrade is the real one
 * (`applyD1Migrations` with wrangler's reader), as `wrangler d1 migrations apply` runs before the new Worker is uploaded. Every old
 * value is kept; the new columns say "begun before 0088": generation 1, no owner, no export prefix (so the export stays at the old
 * keys under archive/<id>/), nothing selected, not cancelled. The fenced Worker carries such a row on (worker/trip-life.test.ts).
 */
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { upTo } from "./test-upgrade-rows";

const db = () => env.DB;

async function emptyDatabase() {
  for (let pass = 0; pass < 5; pass++) {
    const { results } = await db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all<{ name: string }>();
    if (!results.length) return;
    for (const { name } of results) await db().prepare(`DROP TABLE "${name}"`).run().catch(() => undefined);
  }
  throw new Error("could not empty the test database");
}

const OLD = ["trip_id", "name", "hostname", "stage", "requested_by", "requested_at", "updated_at", "cursor", "files", "bytes", "db_rows", "db_bytes", "exported_at", "deleted_at", "export_expires_at", "purged_at", "attempts", "last_error", "lease_until"];
const rows = [
  ["t-going", "Going Trip", "going.test", "export_files", "u-1", "2026-12-25T00:00:00.000Z", "2026-12-25T00:01:00.000Z", "cursor-1", 25, 1000, 40, 900, null, null, null, null, 1, "copy_failed", "2026-12-25T00:02:00.000Z"],
  ["t-gone", "Gone Trip", "gone.test", "done", "u-1", "2026-11-24T00:00:00.000Z", "2026-11-24T00:05:00.000Z", null, 3, 30, 10, 200, "2026-11-24T00:03:00.000Z", "2026-11-24T00:05:00.000Z", "2026-12-24T00:05:00.000Z", null, 0, null, null],
];

describe("migration 0088 over a shared database holding deletes (Q.2)", () => {
  beforeEach(emptyDatabase);
  it("keeps every value of a delete under way and a finished one; the new columns mark both as begun before 0088", async () => {
    await applyD1Migrations(db(), upTo(env.D1_MIGRATIONS, "0086"));
    for (const r of rows) await db().prepare(`INSERT INTO trip_deletions (${OLD.join(",")}) VALUES (${OLD.map(() => "?").join(",")})`).bind(...r).run();
    const before = (await db().prepare("SELECT * FROM trip_deletions ORDER BY trip_id").all()).results;

    await applyD1Migrations(db(), env.D1_MIGRATIONS);
    const applied = (await db().prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>()).results.map((r) => r.name);
    expect(applied).toContain("0088_trip_deletion_fence.shared.sql");
    const after = (await db().prepare("SELECT * FROM trip_deletions ORDER BY trip_id").all<Record<string, unknown>>()).results;
    expect(after).toHaveLength(2);
    after.forEach((row, i) => {
      expect(Object.entries(before[i] as Record<string, unknown>)).not.toHaveLength(0);
      for (const [k, v] of Object.entries(before[i] as Record<string, unknown>)) expect(row[k], `${row.trip_id}.${k}`).toBe(v);
      expect(row).toMatchObject({ generation: 1, lease_owner: null, export_prefix: null, db_key: null, manifest_key: null, cancelled_at: null });
    });
  });
});
