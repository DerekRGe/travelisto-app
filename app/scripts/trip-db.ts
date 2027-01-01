/**
 * Inspect, export, restore and back up one trip's database from a terminal (roadmap 1.7). `wrangler d1` cannot reach a
 * trip's Durable Object, so this talks to the Worker's operator routes (worker/admin-trip-db.ts). The runbook is
 * docs/hosting/trip-database.md.
 *
 *   npm run trip-db -- <command> [<tripId>] [options]
 *
 *   trips                              the trips in the index (id, hostname)
 *   version <id>                       applied and pending migrations
 *   stats <id>                         row count per table and the database size
 *   export <id> --out <dir>            one .sql file, <id>-<timestamp>.sql, that `sqlite3 trip.db < file` loads
 *   import <id> --file <path>          load an export into an EMPTY trip database (all or nothing)
 *   query <id> --sql "<SELECT ...>"    one read-only statement (or --sql-file <path>); rows and bytes are capped
 *   bookmark <id> [--time <ISO>]       the point-in-time bookmark now, or for a time (deployed Worker only)
 *   restore <id> --bookmark <b> | --time <ISO>  --confirm <id>   replace the database with its past state (deployed only)
 *   backups <id>                       the daily backups held in R2
 *   backup-now <id>                    write today's backup now
 *   backup-get <id> --date YYYY-MM-DD --out <dir>   download one (a .sql.gz)
 *   files-copies <id>                  the second copy of the trip's files: when it was checked, and what it holds
 *   files-restore <id> --since YYYY-MM-DD [--confirm <id>]   put back files that went missing since that day (without --confirm: only count)
 *   files-release <id> --confirm <id>  the missing files were meant to go: stop holding their old copies
 *   backup-all --out <dir>             export every trip in the index into <dir>
 *
 *   --url <base>   the Worker to ask: any trip's address, e.g. https://trip.example.org. Default http://localhost:5173
 *   --force        allow --out inside a git repository (an export holds personal data: keep it outside the repo)
 *   --as <email>   local development only (http://localhost): sign in as this address instead of a token
 *
 * The token is read from the environment, never from an argument, and never printed:
 *   TRIP_ADMIN_TOKEN                      the bearer secret (the Worker's ADMIN_TOKEN)
 *   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   a Cloudflare Access service token, when Access sits in front of the Worker
 */
import { createReadStream, createWriteStream, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

export const DEFAULT_URL = "http://localhost:5173";
const COMMANDS = ["trips", "version", "stats", "export", "import", "query", "bookmark", "restore", "backups", "backup-now", "backup-get", "backup-all", "files-copies", "files-restore", "files-release"] as const;
export type Command = (typeof COMMANDS)[number];
const NEEDS_TRIP: Command[] = ["version", "stats", "export", "import", "query", "bookmark", "restore", "backups", "backup-now", "backup-get", "files-copies", "files-restore", "files-release"];

export interface Args {
  command: Command;
  tripId?: string;
  url: string;
  out?: string;
  file?: string;
  sql?: string;
  sqlFile?: string;
  time?: string;
  bookmark?: string;
  confirm?: string;
  date?: string;
  since?: string;
  as?: string;
  force: boolean;
}

const VALUE_FLAGS = new Set(["url", "out", "file", "sql", "sql-file", "time", "bookmark", "confirm", "date", "since", "as"]);

export function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (name === "force") flags.set(name, true);
      else if (VALUE_FLAGS.has(name)) {
        const v = argv[++i];
        if (v === undefined || (v.startsWith("--") && name !== "sql")) throw new Error(`--${name} needs a value`);
        flags.set(name, v);
      } else if (name === "token" || name === "password") throw new Error("The token is read from the TRIP_ADMIN_TOKEN environment variable, never from an argument.");
      else throw new Error(`Unknown option ${a}`);
    } else positional.push(a);
  }
  const [command, tripId, ...rest] = positional;
  if (!command || !(COMMANDS as readonly string[]).includes(command)) throw new Error(`usage: trip-db <${COMMANDS.join("|")}> [<tripId>] [options] (see the top of scripts/trip-db.ts)`);
  if (rest.length) throw new Error(`Unexpected argument ${rest[0]}`);
  const cmd = command as Command;
  if (NEEDS_TRIP.includes(cmd) && !tripId) throw new Error(`${cmd} needs a trip id (trip-db trips lists them)`);
  if (!NEEDS_TRIP.includes(cmd) && tripId) throw new Error(`${cmd} takes no trip id`);
  const s = (k: string) => (typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined);
  const args: Args = { command: cmd, tripId, url: (s("url") ?? DEFAULT_URL).replace(/\/+$/, ""), out: s("out"), file: s("file"), sql: s("sql"), sqlFile: s("sql-file"), time: s("time"), bookmark: s("bookmark"), confirm: s("confirm"), date: s("date"), since: s("since"), as: s("as"), force: flags.get("force") === true };
  if (["export", "backup-get", "backup-all"].includes(cmd) && !args.out) throw new Error(`${cmd} needs --out <directory> (outside the repository: an export holds personal data)`);
  if (cmd === "import" && !args.file) throw new Error("import needs --file <path to an export>");
  if (cmd === "query" && !args.sql && !args.sqlFile) throw new Error('query needs --sql "<statement>" or --sql-file <path>');
  if (cmd === "restore" && !args.bookmark && !args.time) throw new Error("restore needs --bookmark <b> or --time <ISO time>, and --confirm <tripId>");
  if (cmd === "backup-get" && !args.date) throw new Error("backup-get needs --date YYYY-MM-DD");
  if (cmd === "files-restore" && !args.since) throw new Error("files-restore needs --since YYYY-MM-DD, the day the files went missing");
  if (cmd === "files-release" && args.confirm !== args.tripId) throw new Error(`files-release removes old copies for good. Repeat the id to confirm: --confirm ${args.tripId}`);
  if (args.as && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(args.url)) throw new Error("--as is for local development only (a http://localhost address)");
  return args;
}

/** Is `path` inside a git working tree (a `.git` above it)? Exports hold personal data: the tool will not write one into a repository. */
export function insideGitRepo(path: string): boolean {
  let dir = resolve(path);
  while (!existsSync(dir)) dir = dirname(dir); // a folder that will be created: look from the nearest existing parent
  dir = realpathSync(dir);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").slice(0, 15);

export interface Deps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  out: (line: string) => void;
  now: () => Date;
}

class CliError extends Error {}

export async function run(argv: string[], deps: Deps): Promise<number> {
  const args = parseArgs(argv);
  const headers: Record<string, string> = {};
  const token = deps.env.TRIP_ADMIN_TOKEN;
  if (args.as) headers["x-dev-user"] = args.as;
  else if (token) headers.authorization = `Bearer ${token}`;
  else throw new CliError("Set TRIP_ADMIN_TOKEN in the environment (the Worker's ADMIN_TOKEN secret, docs/hosting/trip-database.md), or use --as <email> against a local Worker.");
  if (deps.env.CF_ACCESS_CLIENT_ID && deps.env.CF_ACCESS_CLIENT_SECRET) {
    headers["CF-Access-Client-Id"] = deps.env.CF_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] = deps.env.CF_ACCESS_CLIENT_SECRET;
  }
  const base = `${args.url}/api/admin`;
  const trip = (p: string, id = args.tripId) => `${base}/trips/${encodeURIComponent(id as string)}${p}`;
  const call = async (method: string, url: string, body?: BodyInit, extra: Record<string, string> = {}, init: RequestInit = {}) => {
    const res = await deps.fetch(url, { method, headers: { ...headers, ...extra }, body, ...init });
    if (!res.ok) {
      const text = await res.text();
      let message = text.slice(0, 500);
      try {
        const j = JSON.parse(text) as { error?: string; reason?: string };
        message = j.error ?? j.reason ?? message;
      } catch {}
      throw new CliError(`${method} ${new URL(url).pathname} -> ${res.status}: ${message}`);
    }
    return res;
  };
  const getJson = async (url: string) => (await call("GET", url)).json() as Promise<any>;
  const postJson = async (url: string, body: unknown) => (await call("POST", url, JSON.stringify(body), { "content-type": "application/json" })).json() as Promise<any>;
  const show = (v: unknown) => deps.out(JSON.stringify(v, null, 2));
  const outPath = (name: string) => {
    const dir = resolve(args.out as string);
    if (!args.force && insideGitRepo(dir)) throw new CliError(`${dir} is inside a git repository. An export holds personal data and must not be written there. Pick a folder outside the repository (or pass --force if you are sure).`);
    return join(dir, name);
  };
  /** Stream a response to <path> via a partial file; returns the byte count. The file appears only when complete. */
  const save = async (res: Response, path: string, verify?: (tailText: string) => boolean) => {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const part = `${path}.partial`;
    try {
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(part, { mode: 0o600 }));
      if (verify) {
        const size = statSync(part).size;
        const fh = await open(part, "r");
        const buf = Buffer.alloc(Math.min(size, 200));
        await fh.read(buf, 0, buf.length, size - buf.length);
        await fh.close();
        if (!verify(buf.toString("utf8"))) throw new CliError("the export ended early (no `-- end:` footer): the file was not kept. Run it again.");
      }
      renameSync(part, path);
    } catch (e) {
      rmSync(part, { force: true });
      throw e;
    }
    return statSync(path).size;
  };
  const hasFooter = (tail: string) => /-- end: rows=\d+\n?$/.test(tail);
  const exportOne = async (id: string) => {
    const res = await call("GET", trip("/db/export", id));
    const path = outPath(`${id}-${stamp(deps.now())}.sql`);
    const bytes = await save(res, path, hasFooter);
    deps.out(`${id}: ${bytes} bytes -> ${path}`);
  };

  switch (args.command) {
    case "trips":
      for (const t of (await getJson(`${base}/trips`)).trips as { id: string; hostname: string }[]) deps.out(`${t.id.padEnd(28)} ${t.hostname}`);
      return 0;
    case "version":
      show(await getJson(trip("/db/version")));
      return 0;
    case "stats": {
      const s = await getJson(trip("/db/stats"));
      for (const [t, n] of Object.entries(s.tables as Record<string, number>)) deps.out(`${String(n).padStart(8)}  ${t}`);
      deps.out(`${String(s.rows).padStart(8)}  rows in total, database ${s.databaseSizeBytes} bytes`);
      return 0;
    }
    case "export":
      await exportOne(args.tripId as string);
      return 0;
    case "backup-all": {
      const trips = ((await getJson(`${base}/trips`)).trips as { id: string }[]).map((t) => t.id);
      let failed = 0;
      for (const id of trips) {
        try {
          await exportOne(id);
        } catch (e) {
          failed++;
          deps.out(`${id}: FAILED ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      deps.out(`${trips.length - failed} of ${trips.length} trips exported.`);
      return failed ? 1 : 0;
    }
    case "import": {
      const file = resolve(args.file as string);
      const res = await call("POST", trip("/db/import"), Readable.toWeb(createReadStream(file)) as never, { "content-type": "text/plain" }, { duplex: "half" } as RequestInit);
      const r = (await res.json()) as { rows: number; tables: number; from: { trip: string; exportedAt: string }; people?: { restored: number; already: number; reinvite: { id: string; name: string; reason: string }[] } };
      deps.out(`Imported ${r.rows} rows in ${r.tables} tables into ${args.tripId} (export of ${r.from.trip}, ${r.from.exportedAt}).`);
      if (r.people) {
        deps.out(`People: ${r.people.restored} memberships restored, ${r.people.already} already members.`);
        for (const p of r.people.reinvite) deps.out(`  Invite again: ${p.name} (${p.id}): ${p.reason === "no_account" ? "no account with this id here" : "another member has this name"}. Their history shows under this name until then.`);
      }
      return 0;
    }
    case "query": {
      const sql = args.sql ?? readFileSync(resolve(args.sqlFile as string), "utf8");
      const r = (await postJson(trip("/db/query"), { sql })) as { columns: string[]; rows: unknown[][]; truncated: boolean };
      deps.out(r.columns.join("\t"));
      for (const row of r.rows) deps.out(row.map((v) => (v === null ? "NULL" : String(v))).join("\t"));
      deps.out(`(${r.rows.length} rows${r.truncated ? ", truncated at the row or size cap" : ""})`);
      return 0;
    }
    case "bookmark": {
      const res = await deps.fetch(`${trip("/db/bookmark")}${args.time ? `?at=${encodeURIComponent(args.time)}` : ""}`, { headers });
      const j = (await res.json()) as { available?: boolean; bookmark?: string; reason?: string; error?: string };
      if (res.status === 501 || j.available === false) {
        deps.out(j.reason ?? "Point-in-time recovery is not available here.");
        return 3;
      }
      if (!res.ok) throw new CliError(j.error ?? `bookmark -> ${res.status}`);
      deps.out(j.bookmark as string);
      return 0;
    }
    case "restore": {
      if (args.confirm !== args.tripId) throw new CliError(`restore replaces this trip's whole database. Repeat the id to confirm: --confirm ${args.tripId}`);
      const res = await deps.fetch(trip("/db/restore-to-bookmark"), { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ confirm: args.confirm, bookmark: args.bookmark, time: args.time }) });
      const j = (await res.json()) as { undoBookmark?: string; note?: string; reason?: string; error?: string };
      if (res.status === 501) {
        deps.out(j.reason ?? "Point-in-time recovery is not available here.");
        return 3;
      }
      if (!res.ok) throw new CliError(j.error ?? `restore -> ${res.status}`);
      deps.out(`Restoring. To undo, restore to bookmark ${j.undoBookmark}`);
      return 0;
    }
    case "backups": {
      const list = (await getJson(trip("/backups"))).backups as { date: string; size: number; uploaded: string }[];
      for (const b of list) deps.out(`${b.date}  ${String(b.size).padStart(10)} bytes  written ${b.uploaded}`);
      if (!list.length) deps.out("No backups yet.");
      return 0;
    }
    case "backup-now": {
      const r = await (await call("POST", trip("/backups"))).json();
      deps.out(`Backed up ${(r as { rows: number }).rows} rows (${(r as { bytes: number }).bytes} bytes compressed) as ${(r as { date: string }).date}.`);
      return 0;
    }
    case "files-copies": {
      type Held = { checked_on: string | null; files: number; bytes: number; old: number; held: boolean };
      const s = (await getJson(trip("/file-copies"))) as Held & { shared: Held };
      const line = (who: string, x: Held) => deps.out(`${who}: ${x.checked_on ? `last checked ${x.checked_on}, ${x.files} files copied (${x.bytes} bytes), and ${x.old} copies of files deleted or replaced since` : "not checked in full yet"}${x.held ? " (MANY MISSING)" : ""}`);
      line("This trip", s);
      line("Shared by every trip", s.shared);
      if (s.held || s.shared.held) deps.out("Many files are missing, so no old copy is being removed. If that was a mistake: files-restore. If they were meant to go: files-release.");
      return 0;
    }
    case "files-restore": {
      type Restored = { missing: number; bytes: number; restored: number; lost: number; left: number };
      if (args.confirm === undefined) {
        const r = (await postJson(trip("/file-copies/restore"), { since: args.since })) as Restored;
        deps.out(`${r.missing} files (${r.bytes} bytes) went missing since ${args.since}.${r.missing ? ` To put them back, add --confirm ${args.tripId}` : ""}`);
        return 0;
      }
      let done = 0;
      let lost = 0;
      for (;;) {
        const r = (await postJson(trip("/file-copies/restore"), { since: args.since, confirm: args.confirm })) as Restored;
        done += r.restored;
        lost += r.lost;
        if (!r.left) break;
        deps.out(`${done} put back, ${r.left} to go`);
      }
      deps.out(`${done} files put back. No file that was there was touched.`);
      if (lost) deps.out(`${lost} could not be: their copy was gone too.`);
      return lost ? 1 : 0;
    }
    case "files-release": {
      const r = (await postJson(trip("/file-copies/release"), { confirm: args.confirm })) as { removed: number };
      deps.out(`${r.removed} old copies removed. The rest go 30 days after their file did.`);
      return 0;
    }
    case "backup-get": {
      const res = await call("GET", trip(`/backups/${encodeURIComponent(args.date as string)}`));
      const path = outPath(`${args.tripId}-${args.date}.sql.gz`);
      deps.out(`${await save(res, path)} bytes -> ${path} (gunzip it, then: sqlite3 trip.db < file.sql)`);
      return 0;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), { env: process.env, fetch, out: (l) => console.log(l), now: () => new Date() }).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(2);
    },
  );
}
