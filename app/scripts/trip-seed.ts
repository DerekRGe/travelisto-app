/**
 * Puts a trip row into a local database so the Worker answers on `localhost` / `127.0.0.1` (local dev, the browser
 * suite and the built-artifact smoke suite all run there). The settings come from the plan folder's trip.json
 * (scripts/content-root.ts), checked against the schema before anything is written.
 *
 *   npx tsx scripts/trip-seed.ts          seed the local dev database (.wrangler/state) from the content root
 *
 * As a module: `seedTripSql()` is the SQL that e2e/prepare.ts and scripts/smoke/serve.ts append to the migrations.
 * Production trips are never seeded from here: they are created through the trips index (worker/trips.ts).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseTheme, type Theme } from "../src/shared/theme";
import { GALLERY } from "../src/shared/theme-presets";
import { PREVIEW_ADMIN, seedPeopleSql, seedPeopleStatements } from "../src/test/seed-people";
import type { TripSettings } from "../src/shared/trip-settings";
import { APP_DIR, contentRoot, readTripSettings } from "./content-root";
import { FIXTURE_TRIPS, type FixtureTrip, previewHostname } from "./fixture-trips";

/** The addresses local runs are reached at. */
const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1"] as const;

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

/**
 * A plan folder's look: its own `theme.json` beside trip.json (each fixture trip has one, so the trips show how differently a trip can
 * look: colours, fonts, a backdrop and an emblem of its own), checked by the theme schema; a folder without one gets the first gallery
 * look. `id` is the gallery look it is a copy of, `null` for a look of its own (as the picker stores one).
 */
export function tripLook(root: string): { theme: Theme; id: string | null } {
  const file = join(root, "theme.json");
  if (!existsSync(file)) return { theme: GALLERY[0].theme, id: GALLERY[0].id };
  try {
    return { theme: parseTheme(JSON.parse(readFileSync(file, "utf8"))), id: null };
  } catch (e) {
    throw new Error(`${file} is not a look the theme schema accepts (src/shared/theme.ts): ${e instanceof Error ? e.message : String(e)}`);
  }
}

const sqlId = (id: string | null) => (id === null ? "NULL" : quote(id));

/**
 * SQL that adds the content root's trip at each local hostname (a trip answers on one hostname, so one row each), with its look
 * (`tripLook`) copied onto it the way the picker gives a trip one (worker/themes.ts setTripTheme).
 */
export function seedTripSql(root: string = contentRoot(), hostnames: readonly string[] = LOCAL_HOSTNAMES, overrides: Partial<TripSettings> = {}): string {
  const settings = JSON.stringify({ ...readTripSettings(root), ...overrides });
  const look = tripLook(root);
  const theme = JSON.stringify(look.theme);
  const at = "2026-01-01T00:00:00.000Z";
  return hostnames
    .map((host, i) => `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES (${quote(`local-${i + 1}`)},${quote(host)},${quote(settings)},${quote(theme)},${sqlId(look.id)},${quote(at)},${quote(at)});\n`)
    .join("");
}

/** The address the smoke suite reaches its second trip at: `*.localhost` resolves to the loopback address in browsers. */
export const SECOND_TRIP_HOST = "second.localhost";

/**
 * A second trip for the built-artifact smoke suite: the same plan under another name, storage prefix and hostname, in
 * the second gallery look, with a database of its own like every trip. It exists to show one build serving two looks.
 */
export function secondTripSql(root: string = contentRoot()): string {
  const settings = JSON.stringify({ ...readTripSettings(root), name: "Second Fixture 2028", shortName: "Second 28", storagePrefix: "sf28" });
  const look = GALLERY[1];
  const at = "2026-01-01T00:00:00.000Z";
  return `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES ('smoke-second',${quote(SECOND_TRIP_HOST)},${quote(settings)},${quote(JSON.stringify(look.theme))},${quote(look.id)},${quote(at)},${quote(at)});\n`;
}

/**
 * What the browser suite (e2e/prepare.ts) seeds: the content root's trip at 127.0.0.1 (where the specs run), and a SECOND
 * trip at `localhost`: another id, another name, another database, reachable from the same browser because both names
 * resolve to the loopback address on every platform. The isolation journey (e2e/trip-isolation.spec.ts) opens both.
 * Local development seeds `seedTripSql()` instead (one trip at both addresses).
 */
export function seedTestTripsSql(root: string = contentRoot(), overrides: Partial<TripSettings> = {}): string {
  const first = seedTripSql(root, ["127.0.0.1"], overrides);
  const second = { ...readTripSettings(root), ...overrides, name: "Second Test Trip", shortName: "Second Trip", storagePrefix: "second" };
  const look = GALLERY[1];
  const at = "2026-01-01T00:00:01.000Z";
  // A third, for the history journey (e2e/plan-history.spec.ts): it publishes versions, as the plan journey does on the second, and two specs
  // publishing to one trip at the same moment would take each other's version numbers.
  const third = { ...readTripSettings(root), ...overrides, name: "Third Test Trip", shortName: "Third Trip", storagePrefix: "third" };
  // A fourth, for the same-name journey (e2e/same-name.spec.ts): its two travelers share one display name, which only that trip may have.
  const fourth = { ...readTripSettings(root), ...overrides, name: "Fourth Test Trip", shortName: "Fourth Trip", storagePrefix: "fourth" };
  return (
    `${first}INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES ('second-test','localhost',${quote(JSON.stringify(second))},${quote(JSON.stringify(look.theme))},${quote(look.id)},${quote(at)},${quote(at)});\n` +
    `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES ('history-test','history.localhost',${quote(JSON.stringify(third))},${quote(JSON.stringify(look.theme))},${quote(look.id)},${quote(at)},${quote(at)});\n` +
    `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES ('names-test','names.localhost',${quote(JSON.stringify(fourth))},${quote(JSON.stringify(look.theme))},${quote(look.id)},${quote(at)},${quote(at)});\n`
  );
}

/** The id a non-primary fixture trip has in the local preview. */
export const fixtureTripId = (name: string) => `local-${name}`;

/**
 * The local preview's other trips (roadmap O.16f): every fixture trip but the primary one (which `seedTripSql` seeds at localhost), each as
 * its own trip: its own id, its settings from its own trip.json, at `<name>.localhost`, in its own look (`tripLook`). Their plans go in through
 * the Trip API once the server is up (scripts/preview-boot.ts), as a real trip's would.
 */
export function fixtureTripsSql(trips: readonly FixtureTrip[] = FIXTURE_TRIPS): { sql: string; ids: string[] } {
  const others = trips.filter((t) => !t.primary);
  const at = "2026-01-01T00:00:00.000Z";
  const sql = others
    .map((t) => {
      const look = tripLook(t.root);
      const settings = JSON.stringify(readTripSettings(t.root));
      return `INSERT INTO trips (id,hostname,settings,theme,theme_id,created_at,updated_at) VALUES (${quote(fixtureTripId(t.name))},${quote(previewHostname(t))},${quote(settings)},${quote(JSON.stringify(look.theme))},${sqlId(look.id)},${quote(at)},${quote(at)});\n`;
    })
    .join("");
  return { sql, ids: others.map((t) => fixtureTripId(t.name)) };
}

/** Wrangler's arguments for the seed: on the preview's own state when preview:local says so (PREVIEW_STATE_DIR), else the shared local one. */
export const seedArgs = (file: string, env: NodeJS.ProcessEnv = process.env): string[] => [
  "d1",
  "execute",
  "DB",
  "--local",
  ...(env.PREVIEW_STATE_DIR ? ["--persist-to", env.PREVIEW_STATE_DIR] : []),
  "--file",
  file,
  "--yes",
];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = mkdtempSync(join(tmpdir(), "trip-seed-"));
  try {
    const file = join(dir, "seed.sql");
    // The local preview (PREVIEW_STATE_DIR) seeds every fixture trip; the ordinary local database keeps the one plan it builds.
    const others = process.env.PREVIEW_STATE_DIR ? fixtureTripsSql() : { sql: "", ids: [] };
    // Idempotent: replaces the local rows, so a changed trip.json takes effect on the next run. The sample accounts (src/test/seed-people.ts:
    // Alex the owner and platform admin, Blair and Casey travelers, Mum a follower) are rows in the same tables production uses; the
    // x-dev-user header only picks which of them a local request is signed in as (worker/dev.ts).
    writeFileSync(
      file,
      `DELETE FROM trip_members WHERE trip_id LIKE 'local-%';\nDELETE FROM trips WHERE id LIKE 'local-%';\nDELETE FROM account_grants WHERE user_id LIKE 'seed-%';\nDELETE FROM "user" WHERE id LIKE 'seed-%';\n${seedTripSql()}${others.sql}${seedPeopleSql(["local-1", "local-2", ...others.ids])}${seedPeopleStatements([], [PREVIEW_ADMIN]).join(";\n")};\n`,
    );
    const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
    for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];
    const r = spawnSync(join(APP_DIR, "node_modules", ".bin", "wrangler"), seedArgs(file, env), { cwd: APP_DIR, env, stdio: "inherit" });
    process.exit(r.status ?? 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
