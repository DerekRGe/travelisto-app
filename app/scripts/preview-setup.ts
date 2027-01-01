/**
 * The setup steps of `npm run preview:local` (scripts/preview-local.ts) that are worth a test on their own: writing
 * `.dev.vars`, the addresses it prints, and the plan folder it builds from (roadmap O.1).
 *
 * Nothing here reaches the network or a database.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

/** Writes `.dev.vars` from `.dev.vars.example` when it is missing. A file already there is never touched: it may hold a developer's own values. */
export function ensureDevVars(appDir: string): "created" | "kept" {
  const target = path.join(appDir, ".dev.vars");
  if (existsSync(target)) return "kept";
  copyFileSync(path.join(appDir, ".dev.vars.example"), target);
  return "created";
}

/** The one value of a `KEY=value` line in a dev vars file, or undefined when the key is not set (a commented line is not set). */
export function devVar(text: string, key: string): string | undefined {
  const m = text.match(new RegExp(`^${key}=(.*)$`, "m"));
  return m?.[1].trim() || undefined;
}

/** The addresses the preview is reached at: the trip's own page and the portal (sign-in, My trips). `*.localhost` resolves to this machine. */
export function previewAddresses(port: number, portalHost: string | undefined): { trip: string; portal: string | null } {
  return { trip: `http://localhost:${port}/`, portal: portalHost ? `http://${portalHost}:${port}/` : null };
}

/**
 * A copy of the plan folder (fixtures/trips/lisbon-porto by default), which the preview builds from. The copy is rebuilt every run; the plan
 * the repository holds is not touched. Returns the copy's path. Its photos are put in the local R2 by scripts/fixture-photos.ts.
 */
export function makePreviewPlan(source: string, into: string): string {
  rmSync(into, { recursive: true, force: true });
  mkdirSync(path.dirname(into), { recursive: true });
  cpSync(source, into, { recursive: true });
  return into;
}

/**
 * The preview's own local state (roadmap O.1): its database, R2 files and Durable Objects live here, never in the `.wrangler/state` that
 * `npm run dev`, the browser suite and other work use. The seed deletes and rewrites its sample rows, so it must not run on a developer's own.
 * Wrangler's `--persist-to` and the Vite plugin's `persistState` both add `v3/` below it.
 */
export const PREVIEW_STATE = ".wrangler/preview";

/** Where a preview keeps its files, relative to `app/`: the state (database, R2, Durable Objects) and the work folder (plan copy, asset copy). `npm run guide` uses folders of its own, so it never meets a running `npm run preview:local`. */
export interface PreviewWhere {
  state: string;
  work: string;
}
export const DEFAULT_WHERE: PreviewWhere = { state: PREVIEW_STATE, work: ".preview" };

/**
 * The environment every child of the preview runs in: no account (`CLOUDFLARE_*`, `CF_*`), no inherited plan folder (`TRIP_REPO` wins over
 * `TRIP_CONTENT_ROOT` in scripts/content-root.ts, so it could make the preview seed and build a real trip), the preview's own plan, state and
 * asset folders. `PREVIEW_STATE_DIR` is read by scripts/trip-seed.ts and vite.config.ts; `PREVIEW_PUBLIC_DIR` by vite.config.ts.
 */
export function previewEnv(base: NodeJS.ProcessEnv, appDir: string, plan: string, where: PreviewWhere = DEFAULT_WHERE): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, CI: "1", WRANGLER_SEND_METRICS: "false" };
  for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];
  delete env.TRIP_REPO;
  env.TRIP_CONTENT_ROOT = plan;
  env.PREVIEW_STATE_DIR = path.join(appDir, where.state);
  env.PREVIEW_PUBLIC_DIR = path.join(appDir, where.work, "public");
  env.CONTENT_OUT = path.join(env.PREVIEW_PUBLIC_DIR, "content");
  return env;
}

/** A copy of `public/` for the preview (without the generated `content/`), so the plan built for the preview never lands in the app's own. */
export function makePreviewPublic(appDir: string, work: string = DEFAULT_WHERE.work): string {
  const into = path.join(appDir, work, "public");
  rmSync(into, { recursive: true, force: true });
  mkdirSync(path.dirname(into), { recursive: true });
  cpSync(path.join(appDir, "public"), into, { recursive: true, filter: (src) => path.basename(src) !== "content" });
  return into;
}

/** Wrangler's arguments for the migrations, on the preview's state (never the shared `.wrangler/state`). */
const persistArgs = (appDir: string, state: string): string[] => ["--local", "--persist-to", path.join(appDir, state)];
export const migrateArgs = (appDir: string, state: string = PREVIEW_STATE): string[] => ["d1", "migrations", "apply", "DB", ...persistArgs(appDir, state)];
