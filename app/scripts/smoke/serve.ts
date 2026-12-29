/**
 * Starts the generated Worker and static assets (dist/<the Worker's name> + dist/client) under workerd, for
 * the built-artifact smoke tests. Builds nothing: run `npm run build:fast` first.
 *
 *   tsx scripts/smoke/serve.ts --mode local --port 8788
 *
 * Everything is throwaway: a generated temp config, a temp --persist-to directory with the migrations
 * applied, no Cloudflare login. wrangler.jsonc and the generated output are never written to.
 * The migrations go in as one file in one step (same SQL, same order): `wrangler d1 migrations apply` starts the
 * local database once per migration file, which took about 22 s per server on the GitHub runner, 44 s a run.
 * The migration-by-migration path is still exercised where it matters: the deploy job applies them to production
 * that way, and scripts/recovery-rehearsal.ts does too.
 * Modes (the Worker code is the same in both; only its config differs):
 *   gated  the production gate: a cookie domain and a secret are set, so every request needs a real session; the dev shortcuts are closed.
 *   local  the local-dev identity branch, as .dev.vars sets it up: no cookie domain, the x-dev-user header or
 *          dev_user cookie picks a seeded account. Production never has this config (worker/dev.ts).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { seedPeopleSql } from "../../src/test/seed-people";
import { secondTripSql, seedTripSql } from "../trip-seed";
import { builtWorkerConfig, DEPLOY_POINTER, smokeWorkerConfig } from "./built-worker";

const appDir = resolve(import.meta.dirname, "..", "..");
// dist/<the Worker's name>/wrangler.json, by the pointer the build wrote (built-worker.ts): WRANGLER_CONFIG can name another Worker.
const generated = builtWorkerConfig(appDir);
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
};
const mode = arg("mode") === "gated" ? "gated" : "local";
const port = Number(arg("port") ?? 8788);

if (!generated || !existsSync(join(appDir, "dist", "client", "index.html"))) {
  console.error(`No built app in dist/ (or no ${DEPLOY_POINTER} pointing into it). Run \`npm run build:fast\` first; the smoke suite tests the build, it doesn't make one.`);
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), `smoke-${mode}-`));
const persist = join(dir, "state");
// Workers AI is left out (translation reports itself unavailable), and every path is made absolute from the temp directory.
const config = smokeWorkerConfig(generated, mode);
const configPath = join(dir, "wrangler.json");
writeFileSync(configPath, JSON.stringify(config));

// Never reach an account from here, whatever the caller's shell has set.
const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];
const wrangler = join(appDir, "node_modules", ".bin", "wrangler");

let child: ChildProcess | undefined;
let cleaned = false;
function finish(code: number) {
  if (!cleaned) {
    cleaned = true;
    child?.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(code);
}
process.on("SIGTERM", () => finish(0));
process.on("SIGINT", () => finish(0));

function run(args: string[]): Promise<number> {
  return new Promise((done) => {
    child = spawn(wrangler, args, { cwd: dir, env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => done(code ?? 1));
  });
}

const migrationsDir: string = config.d1_databases[0].migrations_dir;
const schema = join(dir, "schema.sql");
writeFileSync(
  schema,
  readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .map((n) => `-- ${n}\n${readFileSync(join(migrationsDir, n), "utf8")}`)
    .join("\n") + `\n-- the fixture trip, answering on localhost and 127.0.0.1, and a second trip in the other gallery look, and the sample accounts on each\n${seedTripSql()}${secondTripSql()}${seedPeopleSql(["local-1", "local-2", "smoke-second"])}`,
);
const migrated = await run(["d1", "execute", "DB", "--local", "--persist-to", persist, "--config", configPath, "--file", schema, "--yes"]);
if (migrated !== 0) {
  console.error(`Applying local migrations failed (exit ${migrated}).`);
  finish(1);
}
// Exits if workerd refuses the Worker (or the port is taken), which fails the run at once. Otherwise the
// tests wait on /api/health.
const code = await run(["dev", "--config", configPath, "--persist-to", persist, "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(port + 1000), "--show-interactive-dev-session=false", "--log-level", "warn"]);
console.error(`wrangler dev exited (${code}) before the tests finished.`);
finish(code === 0 ? 1 : code);
