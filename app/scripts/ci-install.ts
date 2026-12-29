/**
 * A job's install on the local runner (roadmap T.12): the packages from the runner's cache when it holds this lockfile's,
 * else `npm ci` in full. Run from app/ by plain Node, before anything is installed: node scripts/ci-install.ts
 *
 * The cache is a folder the runner's controller mounts read-only into the job (app/scripts/ci-local.ts, which also says
 * who fills it and how it is checked before every job). It holds one tar, the `node_modules` of a full `npm ci` made in the
 * runner's own image, named for what it was installed from: the hash of package-lock.json, then the hash of package.json
 * without its `scripts` (cacheName). So:
 *
 *   this checkout's two files give   unpack the tar, then run this package's own postinstall, as `npm ci` would have
 *   the tar's name
 *   they do not (a changed lockfile  `npm ci`, exactly as before
 *   or dependency, GitHub's
 *   runners, a developer)
 *
 * Everything in package.json that can change an install (dependencies, overrides, engines, workspaces) is in the name, so
 * a checkout that `npm ci` would refuse never gets the tar: it goes to `npm ci` and fails with npm's own message. Scripts
 * are left out of the name because a pull request often adds one, and none of them runs before the packages are in place.
 * A checkout with its own npm settings (an .npmrc) installs in full too.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Where the controller mounts the cache in the runner's container. TRIP_CI_NPM_CACHE names another folder (the tests). */
export const CACHE_DIR = "/opt/trip-ci-npm";
const sha = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

/** package.json as the cache's maker installs it: everything but the package's own scripts. */
export function withoutScripts(pkgText: string): string {
  const { scripts: _scripts, ...rest } = JSON.parse(pkgText) as Record<string, unknown>;
  return JSON.stringify(rest);
}

/** The tar's name for a lockfile and a package.json, exactly as each file is on disk. */
export const cacheName = (lock: string | Buffer, pkgText: string): string => `${sha(lock)}-${sha(withoutScripts(pkgText))}.tar`;

/** The tar to unpack, or why there is none. */
export function choose(dir: string, cacheDir: string): { tar: string } | { why: string } {
  if (!existsSync(cacheDir)) return { why: "there is no runner cache here" };
  if (existsSync(join(dir, ".npmrc"))) return { why: "this checkout has its own npm settings (.npmrc)" };
  const tar = join(cacheDir, cacheName(readFileSync(join(dir, "package-lock.json")), readFileSync(join(dir, "package.json"), "utf8")));
  return existsSync(tar) ? { tar } : { why: "the runner's cache does not hold the packages for this package-lock.json and package.json" };
}

function install(dir: string, cacheDir: string): number {
  const run = (program: string, args: string[]): number => spawnSync(program, args, { cwd: dir, stdio: "inherit" }).status ?? 1;
  const choice = choose(dir, cacheDir);
  const started = Date.now();
  const took = (): string => `${((Date.now() - started) / 1000).toFixed(1)} s`;
  if ("why" in choice) {
    process.stdout.write(`Installing in full: ${choice.why}.\n`);
    const code = run("npm", ["ci"]);
    process.stdout.write(`npm ci took ${took()}.\n`);
    return code;
  }
  process.stdout.write(`Unpacking the runner's cached packages (${choice.tar}).\n`);
  rmSync(join(dir, "node_modules"), { recursive: true, force: true });
  const code = run("tar", ["-xf", choice.tar]) || run("npm", ["run", "--if-present", "postinstall"]);
  process.stdout.write(`The cached packages took ${took()}.\n`);
  return code;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = install(process.cwd(), process.env.TRIP_CI_NPM_CACHE || CACHE_DIR);
}
