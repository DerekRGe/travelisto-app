/**
 * Drift check for migration 0052: the committed SQL must be exactly the schema Better Auth (with the plugins this engine
 * enables) expects. The migration is generated with `npm run auth:generate` (the `auth` CLI, scripts/auth-cli.ts); this test
 * applies the committed file to an empty database and asks the library's own migrator what it would still have to create or add.
 * A library upgrade, or a plugin added in worker/auth-instance.ts without regenerating, fails here with the command to run.
 */
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { emailOTP } from "better-auth/plugins/email-otp";
import { describe, expect, it } from "vitest";

describe("Better Auth's tables (migration 0052)", () => {
  it("are exactly what the library expects: nothing to create, nothing to add", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(readFileSync(join(import.meta.dirname, "..", "migrations", "0052_better_auth.shared.sql"), "utf8"));
    const options = betterAuth({
      secret: "throwaway-schema-check-secret-0123456789",
      database: db,
      rateLimit: { enabled: true, storage: "database" },
      plugins: [emailOTP({ async sendVerificationOTP() {} })],
    }).options;
    const { toBeCreated, toBeAdded } = await getMigrations(options);
    const fix = "The Better Auth schema changed: run `npm run auth:generate` in app/, copy the statements into a NEW *.shared.sql migration (never edit 0052), and apply it.";
    expect(toBeCreated.map((t) => t.table), fix).toEqual([]);
    expect(toBeAdded.map((t) => `${t.table}: ${Object.keys(t.fields).join(",")}`), fix).toEqual([]);
  });

  it("has the header that records how it was made", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "migrations", "0052_better_auth.shared.sql"), "utf8");
    expect(sql).toMatch(/npm run auth:generate/);
    expect(sql).toMatch(/better-auth\/auth 1\.7\.29/);
  });
});
