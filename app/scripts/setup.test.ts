/**
 * scripts/setup.ts (roadmap O.21a) against a stand-in Cloudflare: every wrangler, npm and git call goes to `fakeCloudflare`, so these
 * tests reach no account. What they hold: each step skips what exists (a second run changes nothing), a failed step resumes, no
 * secret is ever printed or put on a command line, the configuration wrangler reads is valid, and the maintainer's own file is refused.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_readConfig } from "wrangler";
import { describe, expect, it } from "vitest";
import { type Deps, LOCK_FILE, parseArgs, parseEnvFile, readAnswersFile, realRunner, renderConfig, type RunOpts, type RunResult, SetupError, setup, upsertEnvFile } from "./setup";
import { APP_DIR } from "./content-root";

interface Call {
  cmd: string;
  args: string[];
  opts: RunOpts;
}

/** A Cloudflare account and a git checkout, in memory. */
function fakeCloudflare(o: { signedIn?: boolean; accounts?: { id: string; name: string }[]; failDeploy?: boolean; failBulk?: boolean; tracked?: string[]; inGit?: boolean } = {}) {
  const world = {
    signedIn: o.signedIn ?? true,
    dbs: [] as { uuid: string; name: string }[],
    /** Every database ever made gets a new id, as on Cloudflare. */
    dbSerial: 0,
    buckets: new Set<string>(),
    secrets: new Map<string, string>(),
    deploys: 0,
    /** The Worker is on Cloudflare (deployed, and not deleted since). */
    workerLive: false,
    migrations: 0,
    owners: [] as string[],
    failDeploy: o.failDeploy ?? false,
    failBulk: o.failBulk ?? false,
    failMigrate: false,
    calls: [] as Call[],
  };
  const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "" });
  const fail = (stderr = "failed"): RunResult => ({ status: 1, stdout: "", stderr });
  const run = (cmd: string, args: string[], opts: RunOpts = {}): RunResult => {
    world.calls.push({ cmd, args, opts });
    if (cmd === "git") {
      if (!(o.inGit ?? false)) return fail("not a git repository");
      if (args[0] === "rev-parse" && args[1] === "HEAD") return ok("abc123\n");
      if (args[0] === "rev-parse") return ok("true\n");
      if (args[0] === "ls-files") return (o.tracked ?? []).includes(args[2]) ? ok(args[2]) : fail();
      if (args[0] === "check-ignore") return ok();
      return fail();
    }
    if (cmd.endsWith("wrangler")) {
      const [a, b, c] = args;
      if (a === "whoami") return world.signedIn ? ok(`{"loggedIn":true,"email":"owner@example.com","accounts":${JSON.stringify(o.accounts ?? [{ id: "acc-1", name: "Mine" }])}}`) : fail("not authenticated");
      if (a === "login") {
        world.signedIn = true;
        return ok();
      }
      if (a === "d1" && b === "list") return ok(`Listing...\n${JSON.stringify(world.dbs)}`);
      if (a === "d1" && b === "create") {
        world.dbs.push({ uuid: `9a9a9a9a-0000-4000-8000-${String(++world.dbSerial).padStart(12, "0")}`, name: c });
        return ok("created");
      }
      if (a === "r2" && b === "bucket" && c === "info") return world.buckets.has(args[3]) ? ok("{}") : fail("not found");
      if (a === "r2" && b === "bucket" && c === "create") {
        world.buckets.add(args[3]);
        return ok();
      }
      if (a === "secret" && b === "list") return !world.workerLive ? fail("This Worker does not exist on your account. [code: 10007]") : ok(JSON.stringify([...world.secrets.keys()].map((name) => ({ name, type: "secret_text" }))));
      if (a === "secret" && b === "bulk") {
        if (world.failBulk) return fail("network went away");
        for (const [k, v] of Object.entries(JSON.parse(opts.input ?? "{}") as Record<string, string>)) world.secrets.set(k, v);
        return ok("Finished processing secrets file");
      }
      if (a === "deploy") return world.failDeploy ? fail() : (world.deploys++, (world.workerLive = true), ok());
      if (a === "deployments" && b === "list") return world.workerLive ? ok("[]") : fail("This Worker does not exist on your account. [code: 10007]");
      return fail(`unexpected wrangler ${args.join(" ")}`);
    }
    if (cmd.startsWith("npm")) {
      if (args[1] === "db:migrate:remote") {
        if (world.failMigrate) return { status: 1, stdout: `│ 0001_ok.sql │\n│ 0002_bad.sql │\n${"│ 0001_ok.sql │ ✅ │\n│ 0002_bad.sql │ 🕒️ │\n".repeat(50)}`, stderr: '✘ [ERROR] near "TABEL": syntax error' };
        // As Wrangler does: the question, then the whole table again after each migration.
        return world.migrations++ ? ok("✅ No migrations to apply!") : ok(`? About to apply 101 migration(s)\n${"│ 0001_init.sql │ ✅ │\n".repeat(200)}`);
      }
      if (args[1] === "deploy" || args[1] === "build:fast") return world.failDeploy ? fail() : (args[1] === "deploy" && (world.deploys++, (world.workerLive = true)), ok());
      if (args[1] === "accounts") return (world.owners.push(args[4]), ok());
      if (args[0] === "ci") return ok();
    }
    return fail(`unexpected ${cmd} ${args.join(" ")}`);
  };
  return { world, run };
}

/** A throwaway app/ with what setup reads: .nvmrc, the example configuration, an installed wrangler. */
function appDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "setup-test-"));
  copyFileSync(join(APP_DIR, ".nvmrc"), join(dir, ".nvmrc"));
  copyFileSync(join(APP_DIR, "wrangler.example.jsonc"), join(dir, "wrangler.example.jsonc"));
  mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(dir, "node_modules", ".bin", "wrangler"), "");
  return dir;
}

let counter = 0;
function deps(fake: ReturnType<typeof fakeCloudflare>, dir: string, env: NodeJS.ProcessEnv = {}, answers: string[] | null = null) {
  const out: string[] = [];
  const asked: { q: string; secret: boolean; migrations: number }[] = [];
  const d: Deps = {
    run: fake.run,
    appDir: dir,
    env,
    nodeVersion: `v${readFileSync(join(APP_DIR, ".nvmrc"), "utf8").trim()}`,
    random: (n) => `generated-${n}-${++counter}-${"x".repeat(20)}`,
    io: {
      interactive: answers !== null,
      log: (l) => void out.push(l),
      ask: async (q, o = {}) => {
        asked.push({ q, secret: Boolean(o.secret), migrations: fake.world.migrations });
        return answers?.shift() ?? "";
      },
    },
  };
  return { d, out, asked };
}

const FLAGS = ["--yes", "--portal-host", "trips.example.com", "--owner-email", "Pat@Example.com"];

describe("npm run setup, from nothing", () => {
  it("creates the database and the bucket, writes the configuration, migrates, deploys, sets the secrets and makes the owner", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const { d, out } = deps(fake, dir, { RESEND_API_KEY: "re_secret_value_123" });
    expect(await setup(FLAGS, d)).toBe(0);

    const w = fake.world;
    expect(w.dbs.map((x) => x.name)).toEqual(["travelisto-db"]);
    expect([...w.buckets]).toEqual(["travelisto-files", "travelisto-files-copy"]);
    expect(w.migrations).toBe(1);
    expect(w.deploys).toBe(1);
    expect(w.owners).toEqual(["pat@example.com"]);
    expect([...w.secrets.keys()].sort()).toEqual(["ADMIN_TOKEN", "BETTER_AUTH_SECRET", "LOG_ACTOR_KEY", "RESEND_API_KEY", "TRIAGE_TOKEN"]);
    expect(w.secrets.get("RESEND_API_KEY")).toBe("re_secret_value_123");

    // The order: the database exists and is migrated before the Worker is deployed; the secrets go to a Worker that exists.
    const order = w.calls.map((c) => `${c.cmd.split("/").pop()} ${c.args.slice(0, 2).join(" ")}`);
    const at = (s: string) => order.findIndex((x) => x.includes(s));
    expect(at("d1 create")).toBeLessThan(at("run db:migrate:remote"));
    expect(at("run db:migrate:remote")).toBeLessThan(at("run deploy"));
    expect(at("run deploy")).toBeLessThan(at("secret bulk"));
    expect(at("secret bulk")).toBeLessThan(at("run accounts"));

    // Every wrangler call names the deployment's own file, never the tracked wrangler.jsonc; every npm step selects it by WRANGLER_CONFIG.
    for (const c of w.calls.filter((x) => x.cmd.endsWith("wrangler") && !["whoami", "login"].includes(x.args[0]))) expect(c.args.slice(-2)).toEqual(["--config", "wrangler.deploy.jsonc"]);
    for (const c of w.calls.filter((x) => x.cmd.startsWith("npm"))) expect(c.opts.env?.WRANGLER_CONFIG).toBe("wrangler.deploy.jsonc");
    for (const c of w.calls.filter((x) => x.cmd !== "git")) expect(c.opts.env?.CLOUDFLARE_ACCOUNT_ID ?? "acc-1").toBe("acc-1");

    // No secret on a command line or in the output: they travel on standard input only.
    const values = [...w.secrets.values()];
    for (const c of w.calls) for (const v of values) expect(c.args.join(" ")).not.toContain(v);
    for (const v of values) expect(out.join("\n")).not.toContain(v);

    // The configuration wrangler reads: the real database id, the names, the region and the deployment's own vars.
    const config = unstable_readConfig({ config: join(dir, "wrangler.deploy.jsonc") });
    expect(config.name).toBe("travelisto");
    expect(config.d1_databases[0]).toMatchObject({ binding: "DB", database_name: "travelisto-db", database_id: w.dbs[0].uuid });
    expect(config.r2_buckets).toEqual([{ binding: "FILES", bucket_name: "travelisto-files" }, { binding: "FILES_COPY", bucket_name: "travelisto-files-copy" }]);
    expect(config.vars).toMatchObject({ COOKIE_DOMAIN: "example.com", PORTAL_HOST: "trips.example.com", SIGN_IN_FROM: "Travelisto <signin@mail.example.com>", PHOTO_RULE: "open", D1_QUERY_LIMIT: "1000" });
    expect(config.placement).toMatchObject({ region: "aws:us-east-1" });

    // The operator's own tokens: a copy readable by the owner only; the auth secret is not kept anywhere.
    const local = readFileSync(join(dir, ".triage.env"), "utf8");
    expect(local).toContain(`TRIAGE_TOKEN=${w.secrets.get("TRIAGE_TOKEN")}`);
    expect(local).toContain(`TRIP_ADMIN_TOKEN=${w.secrets.get("ADMIN_TOKEN")}`);
    expect(local).toContain("PORTAL_URL=https://trips.example.com");
    expect(local).not.toContain(w.secrets.get("BETTER_AUTH_SECRET"));
    expect(statSync(join(dir, ".triage.env")).mode & 0o777).toBe(0o600);
    // The state keeps answers, never a secret.
    const state = readFileSync(join(dir, ".setup", "state.json"), "utf8");
    for (const v of values) expect(state).not.toContain(v);
    expect(out.join("\n")).toMatch(/Custom domain: trips\.example\.com/);
    expect(out.join("\n")).toMatch(/verify the sending domain mail\.example\.com/);
  });

  it("applies the migrations without a question and says how many, not Wrangler's tables", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const { d, out } = deps(fake, dir, {}, ["", "", "trips.example.org", "", "", "sam@example.org", "", "", "", ""]);
    await setup([], d);
    const call = fake.world.calls.find((c) => c.args[1] === "db:migrate:remote");
    expect(call?.opts.interactive).toBeFalsy();
    expect(call?.opts.env?.CI).toBe("1");
    expect(out.join("\n")).toMatch(/migrations: 101 applied/);
    expect(out.join("\n")).not.toContain("0001_init.sql");
    const again = deps(fake, dir, {});
    await setup(["--yes"], again.d);
    expect(again.out.join("\n")).toMatch(/migrations: nothing new/);
  });

  it("names the failed migration and shows Wrangler's error, not its table, and stops before the deploy", async () => {
    const fake = fakeCloudflare();
    fake.world.failMigrate = true;
    const e = await setup(FLAGS, deps(fake, appDir(), {}).d).then(
      () => null,
      (x: Error) => x,
    );
    expect(e).toBeInstanceOf(SetupError);
    expect(e?.message).toContain('near "TABEL": syntax error');
    expect(e?.message).toContain("failed at 0002_bad.sql");
    expect(e?.message).not.toContain("│");
    expect(fake.world.deploys).toBe(0);
  });

  it("keeps all of a child's output when it is longer than Node's 1 MB default, as a new database's migrations are", () => {
    const r = realRunner(tmpdir())(process.execPath, ["-e", "process.stdout.write('x'.repeat(3 * 1024 * 1024))"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toHaveLength(3 * 1024 * 1024);
  });

  it("refuses a second run in the same checkout while the first waits for an answer, so it cannot swap the configuration", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const first = deps(fake, dir, {}, []);
    let second: unknown;
    let config = "";
    const answers = ["", "", "trips.example.org", "", "", "sam@example.org", "", "", ""];
    first.d.io.ask = async (_q, o = {}) => {
      if (!o.secret) return answers.shift() ?? "";
      config = readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8");
      second = await setup([...FLAGS, "--prefix", "another"], deps(fake, dir, {}).d).catch((e) => e);
      expect(readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8")).toBe(config);
      return "re_first";
    };
    expect(await setup([], first.d)).toBe(0);
    expect(config).toContain('"name": "travelisto"');
    expect(second).toBeInstanceOf(SetupError);
    expect((second as Error).message).toMatch(/Another setup is running/);
    // Released at the end, and after a failure too.
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
    fake.world.failMigrate = true;
    await expect(setup(["--yes"], deps(fake, dir, {}).d)).rejects.toThrow(/migrations failed/);
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
  });

  it("takes over the lock of a run that was stopped", async () => {
    const dir = appDir();
    mkdirSync(join(dir, ".setup"));
    // A process that has ended: its id is free.
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(join(dir, LOCK_FILE), `${gone}\n`);
    expect(await setup(FLAGS, deps(fakeCloudflare(), dir, {}).d)).toBe(0);
  });

  it("names no zone it cannot know, and sends nobody to a step the guide has not got", async () => {
    const { d, out } = deps(fakeCloudflare(), appDir(), {});
    await setup(["--yes", "--portal-host", "trips.test.example.com", "--owner-email", "pat@example.com"], d);
    const text = out.join("\n");
    // The cookie domain (test.example.com) is often not the zone (example.com).
    expect(text).not.toMatch(/zone test\.example\.com/);
    const guide = readFileSync(join(APP_DIR, "..", "docs", "hosting", "self-hosting.md"), "utf8");
    const section = text.match(/self-hosting\.md, "([^"]+)"/)?.[1];
    expect(section).toBeTruthy();
    expect(guide).toContain(`\n## ${section}\n`);
  });

  it("run again, changes nothing: no resource made, no deploy, no secret set, no second owner", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir, { RESEND_API_KEY: "re_1" }).d);
    const before = { secrets: new Map(fake.world.secrets), config: readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8") };
    fake.world.calls = [];
    // The answers are remembered: the second run needs no flags.
    const { d, out } = deps(fake, dir, {});
    expect(await setup(["--yes"], d)).toBe(0);
    expect(fake.world.dbs).toHaveLength(1);
    expect(fake.world.buckets.size).toBe(2);
    expect(fake.world.deploys).toBe(1);
    expect(fake.world.owners).toHaveLength(1);
    expect(fake.world.secrets).toEqual(before.secrets);
    expect(fake.world.calls.some((c) => c.args.includes("create") || c.args.includes("bulk"))).toBe(false);
    expect(readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8")).toBe(before.config);
    expect(out.join("\n")).toMatch(/already deployed/);
  });

  it("deploys again when the Worker was deleted since, though the local mark says this commit is deployed", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir, { RESEND_API_KEY: "re_1" }).d);
    expect(fake.world.deploys).toBe(1);
    // Deleted in the dashboard: its secrets go with it.
    fake.world.workerLive = false;
    fake.world.secrets = new Map();
    const { d, out } = deps(fake, dir, { RESEND_API_KEY: "re_1" });
    expect(await setup(["--yes"], d)).toBe(0);
    expect(fake.world.deploys).toBe(2);
    expect(out.join("\n")).toMatch(/not on Cloudflare any more/);
    expect(fake.world.secrets.has("ADMIN_TOKEN")).toBe(true);
  });

  it("makes the owner again in a replacement database, though the address is the same", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir, {}).d);
    expect(fake.world.owners).toEqual(["pat@example.com"]);
    // The database is deleted and setup makes a new one of the same name (a new id).
    fake.world.dbs = [];
    expect(await setup(["--yes"], deps(fake, dir, {}).d)).toBe(0);
    expect(fake.world.owners).toEqual(["pat@example.com", "pat@example.com"]);
    // A new prefix is a new database too.
    expect(await setup(["--yes", "--prefix", "another"], deps(fake, dir, {}).d)).toBe(0);
    expect(fake.world.owners).toHaveLength(3);
    // And with nothing changed, no further owner run.
    expect(await setup(["--yes"], deps(fake, dir, {}).d)).toBe(0);
    expect(fake.world.owners).toHaveLength(3);
  });

  it("resumes after a failed deploy without making anything twice", async () => {
    const fake = fakeCloudflare({ failDeploy: true });
    const dir = appDir();
    await expect(setup(FLAGS, deps(fake, dir, { RESEND_API_KEY: "re_1" }).d)).rejects.toThrow(/deploy stopped/);
    expect(fake.world.secrets.size).toBe(0);
    fake.world.failDeploy = false;
    expect(await setup(["--yes"], deps(fake, dir, { RESEND_API_KEY: "re_1" }).d)).toBe(0);
    expect(fake.world.dbs).toHaveLength(1);
    expect(fake.world.deploys).toBe(1);
    expect(fake.world.secrets.has("BETTER_AUTH_SECRET")).toBe(true);
  });

  it("never sends a token from app/.triage.env to a Worker that lacks it: that copy may be another deployment's", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    writeFileSync(join(dir, ".triage.env"), "TRIAGE_TOKEN=kept-from-before\nSCRAPE_KEY=mine\n");
    await setup(FLAGS, deps(fake, dir, {}).d);
    expect(fake.world.secrets.get("TRIAGE_TOKEN")).not.toBe("kept-from-before");
    const local = readFileSync(join(dir, ".triage.env"), "utf8");
    expect(local).toContain(`TRIAGE_TOKEN=${fake.world.secrets.get("TRIAGE_TOKEN")}`);
    expect(local).toContain("SCRAPE_KEY=mine");
    // No Resend key given: everything else is done, and the next steps say how to add it.
    expect(fake.world.secrets.has("RESEND_API_KEY")).toBe(false);
  });

  it("after a failed secret upload, sends the same values to the same deployment next time, then forgets them", async () => {
    const fake = fakeCloudflare({ failBulk: true });
    const dir = appDir();
    await expect(setup(FLAGS, deps(fake, dir, {}).d)).rejects.toThrow(/Setting the secrets failed/);
    const pending = readFileSync(join(dir, ".setup", "pending", "acc-1--travelisto.env"), "utf8");
    expect(statSync(join(dir, ".setup", "pending", "acc-1--travelisto.env")).mode & 0o777).toBe(0o600);
    fake.world.failBulk = false;
    expect(await setup(["--yes"], deps(fake, dir, {}).d)).toBe(0);
    expect(pending).toContain(`ADMIN_TOKEN=${fake.world.secrets.get("ADMIN_TOKEN")}`);
    expect(pending).toContain(`TRIAGE_TOKEN=${fake.world.secrets.get("TRIAGE_TOKEN")}`);
    expect(readFileSync(join(dir, ".triage.env"), "utf8")).toContain(`TRIP_ADMIN_TOKEN=${fake.world.secrets.get("ADMIN_TOKEN")}`);
    expect(existsSync(join(dir, ".setup", "pending", "acc-1--travelisto.env"))).toBe(false);
  });

  it("gives a second deployment from the same checkout its own fresh tokens, and keeps the first's", async () => {
    const fake = fakeCloudflare({ failBulk: true });
    const dir = appDir();
    // The first deployment's upload fails, leaving pending values; then the first succeeds.
    await expect(setup([...FLAGS, "--routine"], deps(fake, dir, {}).d)).rejects.toThrow(/secrets failed/);
    fake.world.failBulk = false;
    await setup(["--yes"], deps(fake, dir, {}).d);
    const first = new Map(fake.world.secrets);
    // A second copy: another Worker (a new prefix and portal), whose secrets start empty.
    fake.world.secrets = new Map();
    await setup(["--yes", "--prefix", "second-copy", "--portal-host", "trips.other.example", "--cookie-domain", "other.example"], deps(fake, dir, {}).d);
    const second = fake.world.secrets;
    for (const k of ["ADMIN_TOKEN", "TRIAGE_TOKEN", "AGENT_TOKEN", "BETTER_AUTH_SECRET", "LOG_ACTOR_KEY"]) {
      expect(second.get(k), k).toBeTruthy();
      expect(second.get(k), k).not.toBe(first.get(k));
    }
    const local = parseEnvFile(readFileSync(join(dir, ".triage.env"), "utf8"));
    expect(local.get("TRIP_ADMIN_TOKEN")).toBe(second.get("ADMIN_TOKEN"));
    expect(local.get("PORTAL_URL")).toBe("https://trips.other.example");
    const kept = parseEnvFile(readFileSync(join(dir, ".setup", "operator", "acc-1--travelisto.env"), "utf8"));
    expect(kept.get("TRIP_ADMIN_TOKEN")).toBe(first.get("ADMIN_TOKEN"));
    expect(kept.get("AGENT_TOKEN")).toBe(first.get("AGENT_TOKEN"));
    // Back to the first: its own tokens come back to app/.triage.env, and the second's are set aside in turn.
    fake.world.secrets = first;
    await setup(["--yes", "--prefix", "travelisto", "--portal-host", "trips.example.com", "--cookie-domain", "example.com"], deps(fake, dir, {}).d);
    expect(parseEnvFile(readFileSync(join(dir, ".triage.env"), "utf8")).get("TRIP_ADMIN_TOKEN")).toBe(first.get("ADMIN_TOKEN"));
    expect(parseEnvFile(readFileSync(join(dir, ".setup", "operator", "acc-1--second-copy.env"), "utf8")).get("TRIP_ADMIN_TOKEN")).toBe(second.get("ADMIN_TOKEN"));
  });

  it("makes the routine's token only when the routine is used, and keeps an image key out of the Worker", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup([...FLAGS, "--routine"], deps(fake, dir, { OPENAI_API_KEY: "sk-image-key" }).d);
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(true);
    expect([...fake.world.secrets.values()]).not.toContain("sk-image-key");
    const local = readFileSync(join(dir, ".triage.env"), "utf8");
    expect(local).toContain("OPENAI_API_KEY=sk-image-key");
    expect(local).toContain("IMAGE_PROVIDER=openai");
    expect(local).toContain(`AGENT_TOKEN=${fake.world.secrets.get("AGENT_TOKEN")}`);
  });
});

describe("which assistant", () => {
  const vars = (dir: string) => unstable_readConfig({ config: join(dir, "wrangler.deploy.jsonc") }).vars;
  const saved = (dir: string) => (JSON.parse(readFileSync(join(dir, ".setup", "state.json"), "utf8")) as { answers: { assistant: string } }).answers.assistant;

  it("none by default: no token, and ASSISTANT says none so it does not read as Claude", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir).d);
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(false);
    expect(vars(dir).ASSISTANT).toBe("none");
  });

  it.each([
    ["claude", undefined],
    ["chatgpt", "chatgpt"],
    ["gemini", "gemini"],
  ])("--assistant %s makes its token, writes ASSISTANT only when it is not Claude, names it, and a second run keeps both", async (name, variable) => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const first = deps(fake, dir);
    await setup([...FLAGS, "--assistant", name], first.d);
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(true);
    expect(vars(dir).ASSISTANT).toBe(variable);
    const step = first.out.find((l) => l.startsWith("  5. "));
    expect(step).toMatch(new RegExp(name, "i"));
    if (name !== "claude") expect(step).not.toMatch(/Claude/);
    const text = readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8");
    await setup(["--yes"], deps(fake, dir).d);
    expect(readFileSync(join(dir, "wrangler.deploy.jsonc"), "utf8")).toBe(text);
    expect(saved(dir)).toBe(name);
    expect(fake.world.deploys).toBe(1);
  });

  it.each([
    ["--routine", [...FLAGS, "--routine"], {}],
    ["SETUP_ROUTINE=yes", FLAGS, { SETUP_ROUTINE: "yes" }],
  ])("%s still means claude", async (_how, argv, env) => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(argv, deps(fake, dir, env).d);
    expect(saved(dir)).toBe("claude");
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(true);
  });

  it("reads routine: true in an answers file and in a saved state as claude", async () => {
    const dir = appDir();
    writeFileSync(join(dir, "answers.json"), '{"routine":true}');
    await setup([...FLAGS, "--config", "answers.json"], deps(fakeCloudflare(), dir).d);
    expect(saved(dir)).toBe("claude");
    const state = join(dir, ".setup", "state.json");
    writeFileSync(state, readFileSync(state, "utf8").replace('"assistant": "claude"', '"routine": true'));
    const fake = fakeCloudflare();
    await setup(["--yes"], deps(fake, dir).d);
    expect(saved(dir)).toBe("claude");
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(true);
  });

  it.each([
    ["--routine with --assistant chatgpt", [...FLAGS, "--routine", "--assistant", "chatgpt"], {}],
    ["--no-routine with --assistant claude", [...FLAGS, "--no-routine", "--assistant", "claude"], {}],
    ["SETUP_ROUTINE=yes with --assistant gemini", [...FLAGS, "--assistant", "gemini"], { SETUP_ROUTINE: "yes" }],
    ["--routine with SETUP_ASSISTANT=no", [...FLAGS, "--routine"], { SETUP_ASSISTANT: "no" }],
  ])("refuses %s", async (_how, argv, env) => {
    const fake = fakeCloudflare();
    await expect(setup(argv, deps(fake, appDir(), env).d)).rejects.toThrow(/disagree/);
    expect(fake.world.dbs).toHaveLength(0);
  });

  it("refuses a name it does not know", async () => {
    await expect(setup([...FLAGS, "--assistant", "other"], deps(fakeCloudflare(), appDir()).d)).rejects.toThrow(/one of no, claude, chatgpt, gemini/);
  });

  it("keeps an ASSISTANT written into the configuration by hand, and changes it only when another is named", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup([...FLAGS, "--routine"], deps(fake, dir).d);
    const file = join(dir, "wrangler.deploy.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace('"vars": {', '"vars": {\n    "ASSISTANT": "chatgpt",'));
    await setup(["--yes"], deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("chatgpt");
    expect(saved(dir)).toBe("chatgpt");
    await setup(["--yes", "--assistant", "claude"], deps(fake, dir).d);
    expect(vars(dir)).not.toHaveProperty("ASSISTANT");
  });

  it("tells ChatGPT's task to say which assistant it is, and to take the token as an HTTP secret for the portal only", async () => {
    const { d, out } = deps(fakeCloudflare(), appDir());
    await setup([...FLAGS, "--assistant", "chatgpt"], d);
    const step = out.find((l) => l.startsWith("  5. "));
    expect(step).toContain("set ASSISTANT=chatgpt");
    expect(step).toContain("HTTP secret allowed for trips.example.com only");
  });

  it("with no assistant, names exactly the earlier one's secrets the Worker still has, and deletes none", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup([...FLAGS, "--routine"], deps(fake, dir).d);
    fake.world.secrets.set("ROUTINE_FIRE_URL", "https://routine.test/fire");
    const { d, out } = deps(fake, dir);
    await setup(["--yes", "--assistant", "no"], d);
    expect(out.filter((l) => l.includes("secret delete"))).toEqual([
      "  CLOUDFLARE_ACCOUNT_ID=acc-1 npx wrangler secret delete AGENT_TOKEN --config wrangler.deploy.jsonc",
      "  CLOUDFLARE_ACCOUNT_ID=acc-1 npx wrangler secret delete ROUTINE_FIRE_URL --config wrangler.deploy.jsonc",
    ]);
    expect(out.join("\n")).toMatch(/can still work on your trips/);
    expect(fake.world.secrets.has("AGENT_TOKEN")).toBe(true);
    // Another assistant is chosen instead: the Worker ignores Claude's address, so nothing is said.
    const other = deps(fake, dir);
    await setup(["--yes", "--assistant", "chatgpt"], other.d);
    expect(other.out.join("\n")).not.toMatch(/secret delete/);
  });

  it("turns ChatGPT with old secrets into none, and quotes a configuration path with a space", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const file = ["--wrangler-config", "my copy.jsonc"];
    const chosen = () => unstable_readConfig({ config: join(dir, "my copy.jsonc") }).vars.ASSISTANT;
    await setup([...FLAGS, ...file, "--assistant", "chatgpt"], deps(fake, dir).d);
    fake.world.secrets.set("ROUTINE_FIRE_TOKEN", "old");
    const { d, out } = deps(fake, dir);
    await setup(["--yes", ...file, "--assistant", "no"], d);
    expect(chosen()).toBe("none");
    expect(out).toContain("  CLOUDFLARE_ACCOUNT_ID=acc-1 npx wrangler secret delete ROUTINE_FIRE_TOKEN --config 'my copy.jsonc'");
    await setup(["--yes", ...file, "--assistant", "gemini"], deps(fake, dir).d);
    expect(chosen()).toBe("gemini");
  });

  it("replaces an explicit claude with none, and a second run keeps it", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup([...FLAGS, "--routine"], deps(fake, dir).d);
    const file = join(dir, "wrangler.deploy.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace('"vars": {', '"vars": {\n    "ASSISTANT": "claude",'));
    await setup(["--yes", "--assistant", "no"], deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("none");
    await setup(["--yes"], deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("none");
    expect(saved(dir)).toBe("no");
  });

  it("a Claude wired by hand, which setup was never told of, is not turned off by a rerun", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir).d);
    // As a copy set up before ASSISTANT existed: nothing in the configuration, "no" only assumed, and Claude's address set by hand.
    const file = join(dir, "wrangler.deploy.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace(/\n\s*"ASSISTANT": "none",?/, ""));
    expect(vars(dir)).not.toHaveProperty("ASSISTANT");
    fake.world.secrets.set("ROUTINE_FIRE_URL", "https://routine.test/fire");
    const { d, out } = deps(fake, dir);
    await setup(["--yes"], d);
    expect(vars(dir)).not.toHaveProperty("ASSISTANT");
    expect(out.join("\n")).toMatch(/it was left as it is: Claude/);
    expect(out.join("\n")).not.toMatch(/secret delete/);
    await setup(["--yes", "--assistant", "no"], deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("none");
  });

  it("switching Claude to no deploys again, with ASSISTANT none in what is deployed", async () => {
    const fake = fakeCloudflare({ inGit: true });
    const dir = appDir();
    const deployed: unknown[] = [];
    const run = fake.run;
    fake.run = (cmd, args, opts) => {
      if (args[1] === "deploy") deployed.push(vars(dir).ASSISTANT);
      return run(cmd, args, opts);
    };
    await setup([...FLAGS, "--routine"], deps(fake, dir).d);
    await setup(["--yes", "--assistant", "no"], deps(fake, dir).d);
    expect(deployed).toEqual([undefined, "none"]);
  });

  it("keeps none from the configuration when the saved answers are gone", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir).d);
    rmSync(join(dir, ".setup", "state.json"));
    await setup(FLAGS, deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("none");
    expect(saved(dir)).toBe("no");
  });

  it("keeps a none written into the configuration by hand over the saved answer", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup([...FLAGS, "--routine"], deps(fake, dir).d);
    const file = join(dir, "wrangler.deploy.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace('"vars": {', '"vars": {\n    "ASSISTANT": "none",'));
    await setup(["--yes"], deps(fake, dir).d);
    expect(vars(dir).ASSISTANT).toBe("none");
    expect(saved(dir)).toBe("no");
  });

  it("writes none for a no typed at the question, over a configuration that says nothing", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    await setup(FLAGS, deps(fake, dir).d);
    // An existing copy with no ASSISTANT and no saved answer to it.
    const file = join(dir, "wrangler.deploy.jsonc");
    writeFileSync(file, readFileSync(file, "utf8").replace(/\n\s*"ASSISTANT": "none",?/, ""));
    const state = join(dir, ".setup", "state.json");
    writeFileSync(state, readFileSync(state, "utf8").replace(/\n\s*"assistant": "no",?/, ""));
    expect(vars(dir)).not.toHaveProperty("ASSISTANT");
    expect(readFileSync(state, "utf8")).not.toContain('"assistant"');
    const { d, asked } = deps(fake, dir, {}, ["no"]);
    await setup([], d);
    expect(asked[0].q).toMatch(/assistant/);
    expect(vars(dir).ASSISTANT).toBe("none");
  });

  it("with no assistant on a new deployment, says nothing about secrets", async () => {
    const { d, out } = deps(fakeCloudflare(), appDir());
    await setup(FLAGS, d);
    expect(out.join("\n")).not.toMatch(/secret delete|can still work/);
  });

  it("asks which one, says Gemini is untried, and takes the answer in any case", async () => {
    const fake = fakeCloudflare();
    const dir = appDir();
    const { d, asked } = deps(fake, dir, {}, ["", "", "trips.example.org", "", "", "sam@example.org", "", "", "ChatGPT", ""]);
    await setup([], d);
    expect(asked.find((a) => /assistant/.test(a.q))?.q).toMatch(/gemini \(untried\)/);
    expect(vars(dir).ASSISTANT).toBe("chatgpt");
  });
});

describe("asking", () => {
  it("signs in when Wrangler is not, asks only what it cannot guess, and hides the Resend key as it is typed", async () => {
    const fake = fakeCloudflare({ signedIn: false });
    const dir = appDir();
    // prefix, location: defaults; portal host; cookie domain, sender: defaults; owner email; name, photo rule, routine: defaults
    const { d, asked } = deps(fake, dir, {}, ["", "", "trips.example.org", "", "", "sam@example.org", "", "", "", "re_typed"]);
    expect(await setup([], d)).toBe(0);
    expect(fake.world.calls.some((c) => c.args[0] === "login" && c.opts.interactive)).toBe(true);
    expect(asked.filter((a) => a.secret).map((a) => a.q)).toEqual([expect.stringMatching(/Resend API key/)]);
    expect(asked.filter((a) => !a.secret).every((a) => !/key|token|secret/i.test(a.q))).toBe(true);
    expect(fake.world.secrets.get("RESEND_API_KEY")).toBe("re_typed");
    // Asked with the other questions, before the migrations and the build: nobody waits minutes to type it.
    expect(asked.at(-1)?.migrations).toBe(0);
    // The Worker has it now: not asked again.
    const again = deps(fake, dir, {}, []);
    expect(await setup([], again.d)).toBe(0);
    expect(again.asked).toEqual([]);
    expect(fake.world.owners).toEqual(["sam@example.org"]);
  });

  it("asks again after an answer that does not fit", async () => {
    const fake = fakeCloudflare();
    const { d, out } = deps(fake, appDir(), {}, ["", "", "not a host", "trips.example.org", "", "", "sam@example.org", "", "", "", ""]);
    expect(await setup([], d)).toBe(0);
    expect(out.join("\n")).toMatch(/at least three labels/);
  });
});

describe("refusals", () => {
  it("refuses the upstream maintainer's own configuration, and any file git tracks", async () => {
    const fake = fakeCloudflare({ inGit: true, tracked: ["wrangler.jsonc", "mine.jsonc"] });
    await expect(setup(FLAGS, deps(fake, appDir(), { WRANGLER_CONFIG: "wrangler.jsonc" }).d)).rejects.toThrow(/maintainer's own/);
    await expect(setup([...FLAGS, "--wrangler-config", "mine.jsonc"], deps(fake, appDir()).d)).rejects.toThrow(/tracked by git/);
    expect(fake.world.calls.some((c) => c.cmd.endsWith("wrangler"))).toBe(false);
  });

  it("with --yes, stops on a missing answer and names the flag that gives it", async () => {
    await expect(setup(["--yes"], deps(fakeCloudflare(), appDir()).d)).rejects.toThrow(/--portal-host/);
  });

  it("does not sign in by itself under --yes", async () => {
    await expect(setup(FLAGS, deps(fakeCloudflare({ signedIn: false }), appDir()).d)).rejects.toThrow(/wrangler login/);
  });

  it("needs a chosen account when the login sees several", async () => {
    const accounts = [
      { id: "acc-1", name: "One" },
      { id: "acc-2", name: "Two" },
    ];
    await expect(setup(FLAGS, deps(fakeCloudflare({ accounts }), appDir()).d)).rejects.toThrow(/--account-id/);
    const fake = fakeCloudflare({ accounts });
    expect(await setup([...FLAGS, "--account-id", "acc-2"], deps(fake, appDir()).d)).toBe(0);
    for (const c of fake.world.calls.filter((x) => x.cmd.endsWith("wrangler") && x.args[0] !== "whoami")) expect(c.opts.env?.CLOUDFLARE_ACCOUNT_ID).toBe("acc-2");
  });

  it("stops before any remote write when the existing configuration names another account than the chosen one", async () => {
    const accounts = [
      { id: "acc-1", name: "One" },
      { id: "acc-2", name: "Two" },
    ];
    const dir = appDir();
    const example = readFileSync(join(dir, "wrangler.example.jsonc"), "utf8");
    writeFileSync(join(dir, "wrangler.deploy.jsonc"), example.replace('"name":', '"account_id": "acc-1",\n  "name":'));
    const fake = fakeCloudflare({ accounts });
    await expect(setup([...FLAGS, "--account-id", "acc-2"], deps(fake, dir).d)).rejects.toThrow(/account_id acc-1.*account acc-2/);
    expect(fake.world.calls.filter((c) => c.cmd !== "git").map((c) => c.args[0])).toEqual(["whoami"]);
    expect(fake.world.dbs).toHaveLength(0);
    // The same account in the file and in the choice is fine.
    expect(await setup([...FLAGS, "--account-id", "acc-1"], deps(fakeCloudflare({ accounts }), dir).d)).toBe(0);
  });

  it("never takes a secret as a flag or from the answers file, and keeps off the maintainer's trip-engine names", () => {
    expect(() => parseArgs(["--resend-api-key", "x"])).toThrow(/never a flag/);
    expect(() => readAnswersFile('{"RESEND_API_KEY":"x"}')).toThrow(/environment/);
    expect(readAnswersFile('{"portalHost":"trips.example.com","routine":true}')).toEqual({ portalHost: "trips.example.com", routine: "yes" });
    expect(readAnswersFile('{"assistant":"chatgpt"}')).toEqual({ assistant: "chatgpt" });
    return expect(setup([...FLAGS, "--prefix", "trip-engine-x"], deps(fakeCloudflare(), appDir()).d)).rejects.toThrow(SetupError);
  });

  it("stops on another Node version with the command that fixes it", async () => {
    const fake = fakeCloudflare();
    const { d } = deps(fake, appDir());
    d.nodeVersion = "v18.0.0";
    await expect(setup(FLAGS, d)).rejects.toThrow(/nvm use/);
  });
});

describe("the files it edits", () => {
  it("updates an existing configuration in place and keeps the person's own lines", () => {
    const example = readFileSync(join(APP_DIR, "wrangler.example.jsonc"), "utf8");
    const c = { workerName: "w", dbName: "w-db", dbId: "9a9a9a9a-0000-4000-8000-000000000000", bucketName: "w-files", region: "aws:eu-central-1", vars: { PORTAL_HOST: "a.example.com", PHOTO_RULE: "credited" } };
    const once = renderConfig(example.replace('"PHOTO_RULE": "open"', '"PHOTO_RULE": "open",\n    "LOG_LEVEL": "debug"'), c);
    expect(renderConfig(once, c)).toBe(once);
    expect(once).toContain('"LOG_LEVEL": "debug"');
    expect(once.match(/"PORTAL_HOST": "a\.example\.com"/g)).toHaveLength(1);
    expect(once).toContain('"PHOTO_RULE": "credited"');
    expect(() => renderConfig("{}", c)).toThrow(SetupError);
  });

  it("keeps a quoted sender and the person's comments whole across runs (a JSONC edit, not a text match)", () => {
    const example = readFileSync(join(APP_DIR, "wrangler.example.jsonc"), "utf8");
    const from = '"Travel Team" <signin@mail.example.com>';
    const c = { workerName: "w", dbName: "w-db", dbId: "9a9a9a9a-0000-4000-8000-000000000000", bucketName: "w-files", region: "aws:eu-central-1", vars: { SIGN_IN_FROM: from, PORTAL_HOST: "a.example.com" } };
    const once = renderConfig(example.replace('"vars": {', '"vars": {\n    // my own note\n    "LOG_LEVEL": "debug",'), c);
    const twice = renderConfig(once, c);
    const thrice = renderConfig(twice, { ...c, vars: { ...c.vars, SIGN_IN_FROM: 'Ops "Desk" <ops@mail.example.com>' } });
    expect(twice).toBe(once);
    expect(once).toContain("// my own note");
    for (const [text, sender] of [
      [once, from],
      [thrice, 'Ops "Desk" <ops@mail.example.com>'],
    ]) {
      const dir = mkdtempSync(join(tmpdir(), "setup-config-"));
      writeFileSync(join(dir, "wrangler.jsonc"), text);
      const read = unstable_readConfig({ config: join(dir, "wrangler.jsonc") });
      expect(read.vars).toMatchObject({ SIGN_IN_FROM: sender, LOG_LEVEL: "debug", PORTAL_HOST: "a.example.com" });
      expect(read.name).toBe("w");
      expect(read.d1_databases[0]).toMatchObject({ binding: "DB", database_name: "w-db" });
    }
  });

  it("leaves a configuration from before the second bucket without one", () => {
    const example = readFileSync(join(APP_DIR, "wrangler.example.jsonc"), "utf8");
    const before = example.replace(/,\s*\{ "binding": "FILES_COPY"[^}]*\}/, "");
    expect(before).not.toBe(example);
    const c = { workerName: "w", dbName: "w-db", dbId: "x", bucketName: "w-files", region: "r", vars: {} };
    expect(renderConfig(before, c)).not.toContain("w-files-copy");
    expect(renderConfig(example, c)).toContain('"w-files-copy"');
  });

  it("refuses a configuration that is not valid JSONC instead of editing it", () => {
    const c = { workerName: "w", dbName: "w-db", dbId: "x", bucketName: "w-files", region: "r", vars: {} };
    expect(() => renderConfig('{ "name": "w", ', c)).toThrow(/not valid JSONC/);
  });

  it("sets keys in an env file in place and adds new ones at the end", () => {
    expect(upsertEnvFile("# mine\nA=1\nB=2\n", { B: "3", C: "4" })).toBe("# mine\nA=1\nB=3\nC=4\n");
    expect(upsertEnvFile("", { A: "1" })).toBe("A=1\n");
  });

  it("app/.gitignore ignores everything setup writes", () => {
    const ignore = readFileSync(join(APP_DIR, ".gitignore"), "utf8").split("\n");
    expect(ignore).toEqual(expect.arrayContaining([".setup/", ".triage.env"]));
    expect(existsSync(join(APP_DIR, "..", ".gitignore")) && readFileSync(join(APP_DIR, "..", ".gitignore"), "utf8")).toContain("app/wrangler.deploy.jsonc");
  });
});
