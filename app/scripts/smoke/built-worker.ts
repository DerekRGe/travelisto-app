/**
 * The built Worker the smoke tests start, found the way `wrangler deploy` finds it.
 *
 * The Cloudflare plugin writes the Worker to dist/<its name>/ (the name from the configuration the build read:
 * app/wrangler.jsonc, or WRANGLER_CONFIG's file, roadmap O.17), and ends every build by writing
 * app/.wrangler/deploy/config.json, the pointer to that build's generated wrangler.json. The pipeline's artifact carries
 * the pointer with dist/ (verify.yml), and the deploy follows it. So the smoke follows it too: a deployment whose Worker
 * has another name is tested in the build that ships, never in a folder that is not there.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { smokeVars } from "./fixtures";

/** The pointer the build writes, from app/. */
export const DEPLOY_POINTER = join(".wrangler", "deploy", "config.json");

/** The generated wrangler.json the last build points at, or null when there is no build (or it lies outside dist/). */
export function builtWorkerConfig(appDir: string): string | null {
  const pointer = join(appDir, DEPLOY_POINTER);
  if (!existsSync(pointer)) return null;
  const { configPath } = JSON.parse(readFileSync(pointer, "utf8")) as { configPath?: unknown };
  if (typeof configPath !== "string") return null;
  const generated = resolve(dirname(pointer), configPath);
  const inDist = relative(join(appDir, "dist"), generated);
  if (inDist.startsWith("..") || inDist === "" || !existsSync(generated)) return null;
  return generated;
}

/**
 * The configuration the smoke server hands wrangler: the built one, with every path made absolute (it is written to a
 * temp directory), no Workers AI binding (it needs a Cloudflare login even to start) and the mode's variables.
 */
export function smokeWorkerConfig(generated: string, mode: "local" | "gated") {
  const workerDir = dirname(generated);
  const config = JSON.parse(readFileSync(generated, "utf8"));
  delete config.ai;
  // Vite's bookkeeping, which points back at the configuration the build read.
  for (const key of ["configPath", "userConfigPath", "topLevelName"]) delete config[key];
  config.main = join(workerDir, config.main);
  config.assets.directory = resolve(workerDir, config.assets.directory);
  config.d1_databases = config.d1_databases.map((d: { migrations_dir: string }) => ({ ...d, migrations_dir: resolve(workerDir, d.migrations_dir) }));
  config.vars = { ...config.vars, ...smokeVars(mode) };
  // Local mode is the one without sign-in: the Worker reads the `dev_user` cookie only when no COOKIE_DOMAIN is set, so a shipping
  // configuration's production domain (docs/hosting/self-hosting.md) must not survive. Gated mode sets its own synthetic domain above.
  if (mode === "local") delete config.vars.COOKIE_DOMAIN;
  return config;
}
