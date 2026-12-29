/**
 * Create, update and list the trips of an engine: the rows of the `trips` index in the shared database (migration 0049).
 * A trip's own data lives in its own Durable Object and is created by its first request; this is the only step a new
 * trip needs before it answers at its hostname.
 *
 *   npx tsx scripts/trip-admin.ts upsert <hostname> <path/to/trip.json> [--id <id>] [--remote]
 *   npx tsx scripts/trip-admin.ts list [--remote]
 *
 *   hostname   where the trip answers, e.g. trip.example.org (lower case, no port). One trip per hostname.
 *   trip.json  the trip's settings (src/shared/trip-settings.ts); checked against the schema before anything is written.
 *   --id       the trip's id: the name of its Durable Object and the prefix of its files, so it never changes once the trip
 *              has data. Default: the first label of the hostname ("fx.trips.example.org" -> "fx"). Re-running with the same
 *              id replaces the hostname and settings and keeps the data.
 *   --remote   the deployed database (binding DB). Without it, the local database in .wrangler/state (the one
 *              `npm run dev` uses; create it first with `npm run db:migrate:local`). Nothing is ever sent to Cloudflare
 *              unless --remote is given.
 *   --persist-to <dir>  local only: another local state folder (the tests use it).
 *
 * The SQL goes to `wrangler d1 execute DB` as a temporary --file with every value quoted here: no value is
 * ever put into a shell command line, and wrangler is started without a shell. `--remote` needs `wrangler login` or a
 * CLOUDFLARE_API_TOKEN, like any wrangler command that reaches the account.
 */
import { wranglerRows } from "./wrangler-json";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTripRecord } from "../src/shared/trip-record";
import { APP_DIR } from "./content-root";
import { wranglerArgs as withDeploymentConfig } from "./wrangler-run";

/** The D1 binding's name (wrangler.jsonc), not the database's: wrangler takes either, and the database's name is each deployment's own (roadmap O.17). */
export const DATABASE = "DB";

/** A SQL string literal: single quotes doubled. Nothing else needs escaping inside one in SQLite. */
export const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** "fx.trips.example.org" -> "fx": the default id. */
export const defaultId = (hostname: string) => hostname.trim().toLowerCase().split(".")[0];

/** The statement that adds the trip, or replaces its hostname and settings when the id exists. Throws on an invalid record. */
export function upsertSql(hostname: string, settingsJson: string, id: string = defaultId(hostname), now = new Date().toISOString()): string {
  const record = checkTripRecord({ id, hostname, settings: JSON.parse(settingsJson) });
  return (
    `INSERT INTO trips (id,hostname,settings,created_at,updated_at) VALUES (${quote(record.id)},${quote(record.hostname)},${quote(JSON.stringify(record.settings))},${quote(now)},${quote(now)})\n` +
    "ON CONFLICT(id) DO UPDATE SET hostname=excluded.hostname, settings=excluded.settings, updated_at=excluded.updated_at;\n"
  );
}

export const LIST_SQL = "SELECT id, hostname, json_extract(settings,'$.name') AS name, created_at, updated_at FROM trips ORDER BY created_at, id;\n";

export interface Args {
  command: "upsert" | "list";
  hostname?: string;
  file?: string;
  id?: string;
  remote: boolean;
  persistTo?: string;
}

export function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--remote") flags.set("remote", true);
    else if (a === "--id" || a === "--persist-to") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new Error(`${a} needs a value`);
      flags.set(a.slice(2), v);
    } else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else positional.push(a);
  }
  const [command, hostname, file, ...rest] = positional;
  if (rest.length) throw new Error(`Unexpected argument ${rest[0]}`);
  const remote = flags.get("remote") === true;
  const persistTo = typeof flags.get("persist-to") === "string" ? (flags.get("persist-to") as string) : undefined;
  if (remote && persistTo) throw new Error("--persist-to is for the local database only");
  if (command === "list") {
    if (hostname) throw new Error("list takes no arguments");
    return { command, remote, persistTo };
  }
  if (command === "upsert") {
    if (!hostname || !file) throw new Error("usage: upsert <hostname> <path/to/trip.json> [--id <id>] [--remote]");
    return { command, hostname, file, id: typeof flags.get("id") === "string" ? (flags.get("id") as string) : undefined, remote, persistTo };
  }
  throw new Error("usage: trip-admin.ts upsert <hostname> <path/to/trip.json> [--id <id>] [--remote] | list [--remote]");
}

/** The wrangler arguments for running a SQL file against the local or the deployed database. */
export function wranglerArgs(file: string, opts: { remote: boolean; persistTo?: string; json?: boolean }): string[] {
  return ["d1", "execute", DATABASE, opts.remote ? "--remote" : "--local", ...(opts.persistTo ? ["--persist-to", opts.persistTo] : []), "--file", file, "--yes", ...(opts.json ? ["--json"] : [])];
}

export function runSql(sql: string, opts: { remote: boolean; persistTo?: string; json?: boolean }): { status: number; stdout: string } {
  const dir = mkdtempSync(join(tmpdir(), "trip-admin-"));
  try {
    const file = join(dir, "statement.sql");
    writeFileSync(file, sql);
    // The local path never reaches an account, whatever the caller's shell has set; --remote needs the caller's own login.
    const env: NodeJS.ProcessEnv = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
    if (!opts.remote) for (const key of Object.keys(env)) if (key.startsWith("CLOUDFLARE_") || key.startsWith("CF_")) delete env[key];
    // A read (json) goes as --command: against the deployed database a --file is run as an import, which answers with
    // a summary, not rows. It is still one argument handed to wrangler with no shell in between.
    const base = opts.json ? wranglerArgs(file, opts).flatMap((x) => (x === "--file" ? ["--command"] : x === file ? [sql] : [x])) : wranglerArgs(file, opts);
    // The deployed database is the one in the deployment'"'"'s own configuration when WRANGLER_CONFIG names one (roadmap O.17, O.21), not the tracked wrangler.jsonc.
    const args = opts.remote ? withDeploymentConfig(base) : base;
    const r = spawnSync(join(APP_DIR, "node_modules", ".bin", "wrangler"), args, { cwd: APP_DIR, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    return { status: r.status ?? 1, stdout: r.stdout ?? "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `deps.runSql` is what reaches the database: wrangler here, a stand-in in the tests that are not about wrangler. */
export function main(argv: string[], deps: { runSql: typeof runSql } = { runSql }): number {
  const args = parseArgs(argv);
  const where = args.remote ? "the deployed database" : "the local database";
  if (args.command === "list") {
    const r = deps.runSql(LIST_SQL, { remote: args.remote, persistTo: args.persistTo, json: true });
    if (r.status !== 0) return r.status;
    const rows = wranglerRows(r.stdout);
    if (!rows.length) console.log(`No trips in ${where}.`);
    for (const t of rows) console.log(`${String(t.id).padEnd(24)} ${String(t.hostname).padEnd(40)} ${t.name ?? ""}`);
    return 0;
  }
  const hostname = args.hostname as string;
  const sql = upsertSql(hostname, readFileSync(args.file as string, "utf8"), args.id ?? defaultId(hostname));
  const r = deps.runSql(sql, { remote: args.remote, persistTo: args.persistTo });
  if (r.status === 0) console.log(`Trip ${args.id ?? defaultId(hostname)} answers at ${hostname.toLowerCase()} in ${where}.`);
  return r.status;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
}
