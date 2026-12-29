/** scripts/account-admin.ts: the SQL it writes, its argument rules, and the local path end to end (a throwaway local database). */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { grantSql, hashToken, inviteSql, LIST_ACCOUNTS_SQL, main, newToken, ownerSql, parseArgs } from "./account-admin";
import { APP_DIR, FIXTURE_ROOT } from "./content-root";
import { migratedDatabase, runAdmin } from "./test-sql-stand-in";
import { main as tripAdmin } from "./trip-admin";

const AT = new Date("2026-11-27T10:00:00.000Z");

describe("the SQL", () => {
  it("stores only the token's SHA-256, the same hash the Worker computes, and a 7-day expiry", async () => {
    const token = newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The Worker's own hash (worker/accounts.ts hashToken): SHA-256 of the token's UTF-8 bytes, lower-case hex, written out again here.
    const viaWebCrypto = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hashToken(token)).toBe(viaWebCrypto);
    const sql = inviteSql({ tripId: "t1", email: " Pat@Example.com ", role: "owner", name: "Pat", token, id: "inv-x", now: AT });
    expect(sql).toContain(`'${hashToken(token)}'`);
    expect(sql).not.toContain(token);
    expect(sql).toContain("'pat@example.com'");
    expect(sql).toContain("'2026-11-27T10:00:00.000Z','2026-12-04T10:00:00.000Z')");
    // An older pending invitation for the same address and trip is withdrawn first.
    expect(sql.indexOf("UPDATE invitations SET revoked_at")).toBeLessThan(sql.indexOf("INSERT INTO invitations"));
  });

  it("quotes every value, so a quote in a name cannot end the string", () => {
    const sql = inviteSql({ tripId: "t1", email: "a@example.com", role: "traveler", name: "Dee'); DROP TABLE trips; --", token: "tok", id: "i", now: AT });
    expect(sql).toContain("Dee''); DROP TABLE trips; --");
    const outsideQuotes = sql.replace(/'(?:[^']|'')*'/g, "''");
    expect(outsideQuotes.match(/;/g)).toHaveLength(2); // exactly the two statements' own
  });

  it("refuses a bad email, role or name before writing anything", () => {
    const ok = { tripId: "t", email: "a@example.com", role: "owner" as const, name: "A", token: "t" };
    expect(() => inviteSql({ ...ok, email: "nope" })).toThrow(/email/);
    expect(() => inviteSql({ ...ok, role: "admin" as "owner" })).toThrow(/role/);
    expect(() => inviteSql({ ...ok, name: " " })).toThrow(/name/);
    expect(() => grantSql({ userId: "u", grant: "root" as "platform.admin" })).toThrow(/grant/);
    expect(() => grantSql({ userId: "u", grant: "trips.create", maxTrips: 0 })).toThrow(/max-trips/);
  });

  it("writes a grant that replaces the limit when it is given again", () => {
    const sql = grantSql({ userId: "u-1", grant: "trips.create", maxTrips: 3, now: AT });
    expect(sql).toContain(`VALUES ('u-1','trips.create',3,NULL,'2026-11-27T10:00:00.000Z')`);
    expect(sql).toContain(`ON CONFLICT (user_id,"grant") DO UPDATE SET max_trips=excluded.max_trips;`);
    expect(LIST_ACCOUNTS_SQL).toContain("FROM \"user\" u");
  });
});

describe("the command line", () => {
  it("parses invite, grant and list, and never goes remote by default", () => {
    expect(parseArgs(["invite", "a@example.com", "--trip", "t1", "--role", "owner", "--name", "Pat"])).toMatchObject({ command: "invite", email: "a@example.com", trip: "t1", role: "owner", name: "Pat", remote: false });
    expect(parseArgs(["grant", "a@example.com", "platform.admin", "--remote"])).toMatchObject({ command: "grant", grant: "platform.admin", remote: true });
    expect(parseArgs(["list"])).toMatchObject({ command: "list", remote: false });
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs(["invite", "a@example.com"])).toThrow(/usage/);
    expect(() => parseArgs(["invite", "a@example.com", "--trip", "t", "--role", "king", "--name", "x"])).toThrow(/role/);
    expect(() => parseArgs(["grant", "a@example.com", "everything"])).toThrow(/grant must be/);
    expect(() => parseArgs(["list", "--remote", "--persist-to", "x"])).toThrow(/local database only/);
    expect(() => parseArgs(["list", "--wat"])).toThrow(/Unknown option/);
  });
});

describe("the local path, end to end", () => {
  const state = mkdtempSync(join(tmpdir(), "account-admin-test-"));
  afterAll(() => rmSync(state, { recursive: true, force: true }));
  const bin = (n: string) => join(APP_DIR, "node_modules", ".bin", n);
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  const d1 = (file: string) => spawnSync(bin("wrangler"), ["d1", "execute", "DB", "--local", "--persist-to", state, "--file", file, "--yes"], { cwd: APP_DIR, env, encoding: "utf8" });
  const tsx = (script: string, ...args: string[]) => spawnSync(bin("tsx"), [join(APP_DIR, "scripts", script), ...args, "--persist-to", state], { cwd: APP_DIR, env, encoding: "utf8" });

  // The one case that starts the commands and wrangler for real: arguments, exit codes, printed output and the real local D1.
  it("started as commands: invites the first owner on a real local database, refuses an unknown trip, and lists", () => {
    const schema = join(state, "schema.sql");
    writeFileSync(schema, readdirSync(join(APP_DIR, "migrations")).filter((n) => n.endsWith(".sql")).sort().map((n) => readFileSync(join(APP_DIR, "migrations", n), "utf8")).join("\n"));
    expect(d1(schema).status).toBe(0);
    const file = join(state, "trip.json");
    writeFileSync(file, readFileSync(join(FIXTURE_ROOT, "trip.json")));
    expect(tsx("trip-admin.ts", "upsert", "boot.test", file, "--id", "boot").status).toBe(0);

    const none = tsx("account-admin.ts", "invite", "pat@example.com", "--trip", "no-such-trip", "--role", "owner", "--name", "Pat");
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('no trip "no-such-trip"');

    const made = tsx("account-admin.ts", "invite", "Pat@Example.com", "--trip", "boot", "--role", "owner", "--name", "Pat", "--port", "5199");
    expect(made.status, made.stderr).toBe(0);
    const link = made.stdout.match(/http:\/\/boot\.test:5199\/invite\/([A-Za-z0-9_-]{43})/);
    expect(link, made.stdout).not.toBeNull();
    expect(made.stdout).toContain("Nothing was emailed");

    const listed = tsx("account-admin.ts", "list");
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toMatch(/pat@example\.com\s+boot\s+owner\s+Pat/); // the pending invitation
    expect(listed.stdout).not.toContain(link![1]); // the token itself is never listed
  }, 180_000);
});

describe("the same commands over a stand-in database (no wrangler start)", () => {
  it("invites the first owner, refuses an unknown trip, grants only to an account that exists, and lists", () => {
    const db = migratedDatabase();
    const file = join(mkdtempSync(join(tmpdir(), "account-admin-file-")), "trip.json");
    writeFileSync(file, readFileSync(join(FIXTURE_ROOT, "trip.json")));
    expect(runAdmin(tripAdmin, ["upsert", "boot.test", file, "--id", "boot"], db).status).toBe(0);

    const none = runAdmin(main, ["invite", "pat@example.com", "--trip", "no-such-trip", "--role", "owner", "--name", "Pat"], db);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('no trip "no-such-trip"');

    const made = runAdmin(main, ["invite", "Pat@Example.com", "--trip", "boot", "--role", "owner", "--name", "Pat", "--port", "5199"], db);
    expect(made.status, made.stderr).toBe(0);
    const link = made.stdout.match(/http:\/\/boot\.test:5199\/invite\/([A-Za-z0-9_-]{43})/);
    expect(link, made.stdout).not.toBeNull();
    expect(made.stdout).toContain("Nothing was emailed");

    const early = runAdmin(main, ["grant", "pat@example.com", "platform.admin"], db);
    expect(early.status).toBe(1);
    expect(early.stderr).toContain("has no account");

    // Pat signs in (an account row exists), then the grant works.
    db.exec(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES ('u-pat','Pat','pat@example.com',1,'t','t');\n`);
    const granted = runAdmin(main, ["grant", "pat@example.com", "platform.admin"], db);
    expect(granted.status, granted.stderr).toBe(0);
    expect(runAdmin(main, ["grant", "pat@example.com", "trips.create", "--max-trips", "2"], db).status).toBe(0);

    const listed = runAdmin(main, ["list"], db);
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toMatch(/pat@example\.com\s+Pat\s+trips=0\s+grants=platform\.admin,trips\.create/);
    expect(listed.stdout).toMatch(/pat@example\.com\s+boot\s+owner\s+Pat/); // the pending invitation
    expect(listed.stdout).not.toContain(link![1]); // the token itself is never listed
  });
});

describe("owner: the first owner with no trip (npm run setup, roadmap O.21a)", () => {
  it("makes the account and both grants, and a second run changes nothing", () => {
    const db = migratedDatabase();
    const first = runAdmin(main, ["owner", "Pat@Example.com", "--name", "Pat"], db);
    expect(first.status, first.stderr).toBe(0);
    const again = runAdmin(main, ["owner", "pat@example.com", "--name", "Someone else"], db);
    expect(again.status, again.stderr).toBe(0);
    const listed = runAdmin(main, ["list"], db);
    expect(listed.stdout).toContain("Accounts in the local database: 1");
    expect(listed.stdout).toMatch(/pat@example\.com\s+Pat\s+trips=0\s+grants=(platform\.admin,trips\.create|trips\.create,platform\.admin)/);
  });

  it("keeps an existing account's id and quotes every value", () => {
    const sql = ownerSql({ email: "a@example.com", name: "O'Neil", id: "u-1", now: AT });
    expect(sql).toContain("'O''Neil'");
    expect(sql).toContain('ON CONFLICT(email) DO NOTHING');
    expect(() => ownerSql({ email: "nope", name: "A" })).toThrow(/email/);
    expect(() => parseArgs(["owner", "a@example.com"])).toThrow(/usage/);
  });
});
