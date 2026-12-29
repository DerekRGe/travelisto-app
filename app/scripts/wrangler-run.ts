/**
 * Run wrangler against the deployment's own configuration (roadmap O.17).
 *
 *   tsx scripts/wrangler-run.ts d1 migrations apply DB --local
 *
 * Without WRANGLER_CONFIG it runs plain `wrangler <args>` (the tracked wrangler.jsonc). With it, `--config <file>` is added, so a
 * self-hoster's git-ignored file (app/wrangler.deploy.jsonc, copied from wrangler.example.jsonc) is the one the database
 * scripts use. One wrapper keeps that cross-shell: an environment variable inside an npm script is read differently by sh and cmd.
 * `npm run deploy` needs no flag: `WRANGLER_CONFIG=... npm run build` makes the build write the deployable configuration, and
 * `wrangler deploy` follows it (a `--config` there would skip it).
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The arguments wrangler gets: `--config <WRANGLER_CONFIG>` added when it is set and the caller gave none. */
export function wranglerArgs(args: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const config = env.WRANGLER_CONFIG?.trim();
  if (!config || args.includes("--config") || args.includes("-c")) return args;
  return [...args, "--config", config];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bin = join(import.meta.dirname, "..", "node_modules", ".bin", process.platform === "win32" ? "wrangler.cmd" : "wrangler");
  const run = spawnSync(bin, wranglerArgs(process.argv.slice(2)), { stdio: "inherit", shell: process.platform === "win32" });
  process.exit(run.status ?? 1);
}
