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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth } from "./auth-instance";
import { createHarness, type Harness } from "./test-harness";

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

// The Worker turns the library's own check at run time off (worker/auth-instance.ts), so this is the only place a mismatch shows.
describe("the instance the Worker really builds", () => {
  let h: Harness;
  beforeAll(async () => void (h = await createHarness()), 60_000);
  afterAll(() => h.dispose());

  /** The library's own check, turned on for this instance only: null, or the error code it answers with. */
  const mismatch = async (): Promise<string | null> => {
    const { options } = createAuth(h.env, new Request("http://trip.test/"), "throwaway-schema-check-secret-0123456789");
    expect(options.advanced.database.validateSchema).toBe(false);
    const checked = betterAuth({ ...options, advanced: { ...options.advanced, database: { validateSchema: true } } });
    const { checkSchema } = await checked.$context;
    if (!checkSchema) throw new Error("the library no longer offers its schema check on the context: find its new place, or this test checks nothing");
    try {
      await checkSchema();
      return null;
    } catch (e) {
      return String((e as { code?: unknown }).code ?? e);
    }
  };

  it("finds everything it needs once all migrations are applied", async () => {
    expect(await mismatch()).toBeNull();
  });

  it.each([
    ["session", "ipAddress"],
    ["verification", "id"],
  ])("would say so if %s.%s were gone", async (table, column) => {
    await h.db.prepare(`ALTER TABLE "${table}" RENAME COLUMN "${column}" TO "gone"`).run();
    try {
      expect(await mismatch()).toBe("SCHEMA_MISMATCH");
    } finally {
      await h.db.prepare(`ALTER TABLE "${table}" RENAME COLUMN "gone" TO "${column}"`).run();
    }
  });
});
