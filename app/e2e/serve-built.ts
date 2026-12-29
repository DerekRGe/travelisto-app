/**
 * The browser suite's server: a build of the app, served under workerd (roadmap T.7). Run by playwright.config.ts's webServer
 * command after e2e/prepare.ts has made the sandbox in app/.e2e/.
 *
 *   tsx e2e/serve-built.ts --index 0     the first server: builds, then serves on E2E_PORT with .e2e/state
 *   tsx e2e/serve-built.ts --index 2     another worker's server (e2e/servers.ts): serves that build on E2E_PORT+2 with .e2e/state-2
 *
 *   .e2e/dist/    this run's build, against the sandbox plan (.e2e/trip). Never app/dist/, which stays the artifact the smoke
 *                 tests and the deploy use.
 *   app/.wrangler/deploy/config.json  wrangler's pointer to the build a deploy ships. The build step rewrites it; this puts it back,
 *                 so a journey run between `npm run build` and `wrangler deploy` cannot redirect the deploy (e2e/servers.spec.ts checks).
 *   .e2e/built/   the wrangler config for that build (the generated one, with absolute paths and no Workers AI binding, which
 *                 needs a Cloudflare login even to start) and a copy of the sandbox's .dev.vars, which wrangler reads from beside
 *                 its config. So the development shortcuts are open exactly as on the dev server (worker/dev.ts decides by
 *                 configuration and hostname, not by build mode).
 *   .e2e/state/   the database and R2 that prepare.ts seeded: wrangler and the Vite plugin keep local state in the same layout.
 *                 prepare.ts copies it to state-1, state-2, ... for the other workers' servers before any server starts.
 *   .e2e/server.log  everything the build steps and workerd print (server-1.log, ... for the others). A run's own output stays the tests'; read this after a failure.
 *
 * SIGTERM (Playwright's gracefulShutdown) or SIGINT stops wrangler and its workerd, and this process exits when they have.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serverPort } from "./servers";

const appDir = resolve(import.meta.dirname, "..");
const sandbox = join(appDir, ".e2e");
const flag = process.argv.indexOf("--index");
const index = Number(flag === -1 ? 0 : process.argv[flag + 1]);
const port = serverPort(index);
const bin = (name: string) => join(appDir, "node_modules", ".bin", name);

// Never reach an account from here, whatever the caller's shell has set. The plan to build is the sandbox's copy.
const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", TRIP_CONTENT_ROOT: join(sandbox, "trip") };
for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];

const logPath = join(sandbox, index === 0 ? "server.log" : `server-${index}.log`);
const log = openSync(logPath, "a");
const fail = (what: string, code: number | null): never => {
  process.stderr.write(`e2e/serve-built.ts: ${what} failed (exit ${code ?? "none"}). Its output is in ${logPath}.\n`);
  process.exit(code || 1);
};

// The first server makes the build and its config; the others start after it is up and serve what it made.
const serveDir = join(sandbox, "built");
const configPath = join(serveDir, "wrangler.json");
if (index === 0) {
  // The Cloudflare plugin ends every build by writing app/.wrangler/deploy/config.json, which tells a later `wrangler deploy`
  // which build to ship. This build is the sandbox's and must never be that one: the pointer is put back as it was.
  const pointer = join(appDir, ".wrangler", "deploy", "config.json");
  const before = existsSync(pointer) ? readFileSync(pointer) : null;
  const putBack = () => (before ? writeFileSync(pointer, before) : rmSync(pointer, { force: true }));
  for (const [what, cmd, args] of [
    ["building the sandbox plan's content", bin("tsx"), ["scripts/build-content.ts"]],
    ["bundling the app into .e2e/dist", bin("vite"), ["build", "--outDir", ".e2e/dist", "--logLevel", "warn"]],
  ] as const) {
    const r = spawnSync(cmd, args, { cwd: appDir, env, stdio: ["ignore", log, log] });
    putBack();
    if (r.status !== 0) fail(what, r.status);
  }

  const workerDir = join(sandbox, "dist", "trip_engine_app");
  const config = JSON.parse(readFileSync(join(workerDir, "wrangler.json"), "utf8"));
  delete config.ai;
  // Vite's bookkeeping, which points back at wrangler.jsonc. Relative paths become absolute, since the config moves.
  for (const key of ["configPath", "userConfigPath", "topLevelName"]) delete config[key];
  config.main = join(workerDir, config.main);
  config.assets.directory = resolve(workerDir, config.assets.directory);
  config.d1_databases = config.d1_databases.map((d: { migrations_dir: string }) => ({ ...d, migrations_dir: resolve(workerDir, d.migrations_dir) }));
  mkdirSync(serveDir, { recursive: true });
  writeFileSync(configPath, JSON.stringify(config));
  copyFileSync(join(sandbox, ".dev.vars"), join(serveDir, ".dev.vars"));
} else {
  // The build is there once the first server answers: it listens only after making it. (prepare.ts emptied .e2e/ before that, so
  // a config found earlier could be the last run's.)
  const deadline = Date.now() + 100_000;
  for (;;) {
    const up = await fetch(`http://127.0.0.1:${serverPort(0)}/api/health`).then((r) => r.ok, () => false);
    if (up && existsSync(configPath)) break;
    if (Date.now() > deadline) fail("waiting for the first server and its build", 1);
    await new Promise((r) => setTimeout(r, 250));
  }
}

let child: ChildProcess | undefined;
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  if (!child || child.exitCode !== null) process.exit(0);
  // wrangler stops its workerd on SIGTERM; this process exits from the child's exit event, so nothing is left behind it.
  child.kill("SIGTERM");
  setTimeout(() => child?.kill("SIGKILL"), 8_000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

// Exits if workerd refuses the Worker or the port is taken, which fails the run at once. Otherwise Playwright waits on /api/health.
child = spawn(
  bin("wrangler"),
  ["dev", "--config", configPath, "--persist-to", join(sandbox, index === 0 ? "state" : `state-${index}`), "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(port + 1000), "--show-interactive-dev-session=false", "--log-level", "warn"],
  { cwd: serveDir, env, stdio: ["ignore", log, log] },
);
child.on("exit", (code) => {
  closeSync(log);
  if (stopping) process.exit(0);
  fail("wrangler dev", code);
});
