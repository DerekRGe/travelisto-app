/**
 * The host-wide lane for heavy work (audit findings C2, C3, C4): browser journeys, the smoke and Worker-test sessions take
 * it one at a time on this machine, because several checkouts (git worktrees, one per agent) starting them at once slow each
 * other until five-second waits fail.
 *
 * A lock is a directory holding `owner.json` ({ token, pid, startedAt }). The directory is built complete in a private
 * temporary name and `rename`d into place, so the owner is on disk from the first instant (rename onto an existing,
 * non-empty directory fails: that is the atomic "take"). A lock is stale when its owner's process is gone. Reclaiming
 * takes a short-lived guard, re-reads the owner under it, and moves the stale directory aside only if it still holds the token
 * that was judged stale, so a reclaimer that was slow cannot remove a newer owner's lock. Release checks the token: a
 * handle that is not the owner frees nothing.
 *
 * Reentrancy: the holder exports HEAVY_LANE_HELD=<token>. A child (Playwright workers, a Worker test started inside a
 * browser run, vitest's other projects) skips the wait only while the lock on disk still holds that token.
 * CI runs one job per machine and skips the lane. HEAVY_LANE=off (or the old E2E_QUEUE=off) skips it by hand.
 * A holder killed by SIGKILL cannot stop its children (dev server, workerd, browsers), and they are reparented, often into
 * groups of their own (Playwright starts its web server detached). What they all keep is the environment: every descendant
 * inherits HEAVY_LANE_HELD=<token>. So the reclaimer that judges a holder dead ends every process still carrying that token
 * (SIGTERM, then SIGKILL after a grace) before it removes the lock. The token is a random UUID, so no unrelated process
 * (a shell, another group) can match, and a live holder is never judged stale, so its children are never touched. A light
 * slot's tree carries HEAVY_LANE_LIGHT_HELD=<token> instead; the reclaimer searches for the token under both names.
 * A live holder that gets SIGINT or SIGTERM, or exits, does the same for its own tree (Q.5, audit R7): it SIGTERMs every process
 * carrying its token, SIGKILLs the ones left after HEAVY_LANE_GRACE_MS (3 s by default), waits for them to go, and only then
 * releases (token-checked, so a lock that already names a successor is left alone). One that will not die even from SIGKILL keeps
 * the lane held. The owner record also holds the owner's process start time (`pidStart`), so a recycled pid is not taken for the
 * owner: it counts as live only while the process holding the pid started when the owner did.
 * HEAVY_LANE_DIR moves the lane (the tests use it so they never touch the real one). HEAVY_LANE_TRACE=<file> appends a line
 * for each reclaim, so a test can count them.
 *
 * Two kinds of take share these locks (roadmap R.3, R.6):
 *  - the HEAVY lane: one holder at a time (browser journeys, the smoke, Worker-test sessions); HEAVY_LANE_HELD.
 *  - the LIGHT counter: HEAVY_LANE_LIGHT_SLOTS (2) slot locks, `<lane>.light-0`, `<lane>.light-1`, each its own lock
 *    in the same format; a light take is the first slot it can get, so at most two run at once. It is for `tsc -b`, lint,
 *    `vite build` and Vitest runs (scripts/lane-run.ts wraps the first three, vitest.config.ts takes it for the last).
 *    HEAVY_LANE_LIGHT_HELD=<token> lets its children skip the wait, and so does holding the heavy lane (a browser run that
 *    builds the app does not wait on itself). A take only ever waits for a lock of its own kind, and a nested take of a kind
 *    the process tree already holds is skipped, so no wait cycle is possible: `npm run build` runs its steps one after another,
 *    each taking and releasing a slot in turn.
 * Every take is recorded (`<lane>.runs`, one JSON line per finished take, the last RECORD_LIMIT kept) and a waiter lists itself
 * in `<lane>.waiting/` while it waits; `npm run lane` (scripts/lane.ts) prints the holders, the waiters and the last runs.
 * These files name a command by its program and allowlisted options only (describeCommand), never what a person typed into
 * its arguments, and are created readable by their owner only (0600; their folders 0700).
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface LockHandle {
  readonly path: string;
  readonly token: string;
}
interface Owner {
  token: string;
  pid: number;
  startedAt: number;
  /** The owner process's start time as `ps` prints it, so a recycled pid is not mistaken for the owner (absent in older lock files). */
  pidStart?: string;
  /** What took it, for `npm run lane` (absent in older lock files). */
  kind?: "heavy" | "light";
  command?: string;
  worktree?: string;
}

export const HELD_ENV = "HEAVY_LANE_HELD";
export const LIGHT_ENV = "HEAVY_LANE_LIGHT_HELD";
/** The most lines the run record keeps. */
export const RECORD_LIMIT = 300;
const GUARD_STALE_MS = 15_000;
/** A lock directory with no readable owner file cannot be ours (we build it complete): stale after this long. */
const ORPHAN_MS = 10_000;

export function lanePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.HEAVY_LANE_DIR ?? path.join(tmpdir(), "trip-engine-heavy.lane");
}

/** The light counter's slot locks: HEAVY_LANE_LIGHT_SLOTS of them (two by default). */
export function lightPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const n = Number(env.HEAVY_LANE_LIGHT_SLOTS);
  return Array.from({ length: Number.isInteger(n) && n > 0 ? n : 2 }, (_, i) => `${lanePath(env)}.light-${i}`);
}
export const recordPath = (env: NodeJS.ProcessEnv = process.env) => `${lanePath(env)}.runs`;
export const waitingPath = (env: NodeJS.ProcessEnv = process.env) => `${lanePath(env)}.waiting`;

const sleepSync = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** When `pid` started, as `ps -o lstart=` prints it; null when it cannot be read (the process is gone, or `ps` failed). */
export function startOf(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Alive and not a zombie. A child of this very process that was just killed stays a zombie until it is reaped, and this
 * process cannot reap while it waits synchronously: it has stopped running, which is all the lane cares about.
 */
function running(pid: number): boolean {
  if (!alive(pid)) return false;
  try {
    return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim().startsWith("Z");
  } catch (e) {
    // ps exits 1 when no process has that pid (it ended since the check above). Any other failure (ps could not start on a
    // busy host) says nothing about the pid: count it as running, so the lane stays held rather than freed beside it.
    return (e as { status?: number }).status === 1 ? false : alive(pid);
  }
}

export function readOwner(lock: string): Owner | null {
  try {
    const o = JSON.parse(readFileSync(path.join(lock, "owner.json"), "utf8")) as Owner;
    return typeof o.token === "string" && Number.isInteger(o.pid) ? o : null;
  } catch {
    return null;
  }
}

function ageMs(p: string): number {
  try {
    return Date.now() - statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * The recorded owner is still the process that took the lane: its pid is alive and, when a start time was recorded, the
 * process now holding that pid started at that time (a pid can be recycled by an unrelated process). When the start time
 * cannot be read the pid alone decides, which errs toward keeping the lane.
 */
function ownerLive(owner: Owner): boolean {
  if (!alive(owner.pid)) return false;
  if (!owner.pidStart) return true;
  const now = startOf(owner.pid);
  return now === null || now === owner.pidStart;
}

/** Stale: its owner process is gone, or the directory has no owner file and has sat that way too long. */
function isStale(lock: string, owner: Owner | null): boolean {
  return owner ? !ownerLive(owner) : ageMs(lock) > ORPHAN_MS;
}

/**
 * Pids (other than ours) whose environment carries <envName>=<token> for any of `envNames` (HEAVY_LANE_HELD by default), read
 * from `ps` (macOS `-E`, Linux `e`).
 */
export function tokenHolders(token: string, envNames: string | readonly string[] = HELD_ENV): number[] {
  let out: string;
  try {
    out = execFileSync("ps", [process.platform === "darwin" ? "-axEww" : "axeww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return [];
  }
  const needles = (typeof envNames === "string" ? [envNames] : envNames).map((n) => ` ${n}=${token}`);
  const pids: number[] = [];
  for (const line of out.split("\n")) {
    if (!needles.some((needle) => line.includes(needle))) continue;
    const pid = Number(line.trim().split(/\s+/, 1)[0]);
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid && pid !== process.ppid) pids.push(pid);
  }
  return pids;
}

/** The SIGTERM grace before SIGKILL; HEAVY_LANE_GRACE_MS shortens it (the tests). */
function graceMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.HEAVY_LANE_GRACE_MS);
  return Number.isFinite(n) && n > 0 ? n : 3_000;
}

/** End what a dead holder left running: SIGTERM, then SIGKILL after a grace. Returns how many it found. Exported for the tests. */
export function endChildrenOf(token: string, grace = graceMs()): number {
  return stopHolders(token, grace).found;
}

/**
 * SIGTERM every process still carrying the token, then SIGKILL the ones left after the grace, and wait for them to go.
 * `left` is how many are still running afterwards (one that does not die even from SIGKILL): the lane must not be freed
 * while it is above zero.
 */
export function stopHolders(token: string, grace = graceMs(), envNames: string | readonly string[] = HELD_ENV): { found: number; left: number } {
  const first = tokenHolders(token, envNames);
  let left = first;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    for (const pid of left) {
      try {
        process.kill(pid, signal);
      } catch {
        /* already gone */
      }
    }
    const until = Date.now() + (signal === "SIGTERM" ? grace : 2_000);
    while (Date.now() < until && (left = left.filter(running)).length) sleepSync(50);
    if (!left.length) break;
  }
  return { found: first.length, left: left.filter(running).length };
}

/** How long a waiting run sleeps between attempts; HEAVY_LANE_POLL_MS shortens it (the tests). */
function pollMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.HEAVY_LANE_POLL_MS);
  return Number.isFinite(n) && n > 0 ? n : 2_000;
}

/** Build the lock complete, then rename it into place. */
function install(lock: string, meta: Partial<Owner> = {}): LockHandle | null {
  const token = randomUUID();
  const tmp = `${lock}.${token}.new`;
  mkdirSync(path.dirname(lock), { recursive: true });
  mkdirSync(tmp, { mode: 0o700 });
  writeFileSync(path.join(tmp, "owner.json"), JSON.stringify({ token, pid: process.pid, startedAt: Date.now(), pidStart: startOf(process.pid) ?? undefined, ...meta } satisfies Owner), { mode: 0o600 });
  try {
    renameSync(tmp, lock);
    return { path: lock, token };
  } catch {
    rmSync(tmp, { recursive: true, force: true });
    return null;
  }
}

/**
 * Remove `lock` if, and only if, it still holds the stale owner we judged (`seen`: its token, or null for an orphan).
 * Returns true when the lock is gone (by us or already). Exported for the tests.
 */
export function reclaim(lock: string, seen: string | null): boolean {
  const guard = `${lock}.reclaim`;
  try {
    mkdirSync(guard);
  } catch {
    // Another reclaimer is at work (it takes milliseconds). Only a guard left by a crashed one is taken over.
    if (ageMs(guard) > GUARD_STALE_MS) rmSync(guard, { recursive: true, force: true });
    return false;
  }
  try {
    const now = readOwner(lock);
    if (seen === null ? now !== null : now?.token !== seen) return false; // a newer owner, or the lock is gone already
    if (!isStale(lock, now)) return false;
    // Before the lock is freed: the next run must not start beside them. One that will not die keeps the lane held.
    // Both variables are searched, whatever kind of lock this is: a light slot's command (tsc, vite build) carries
    // HEAVY_LANE_LIGHT_HELD, the heavy lane's tree HEAVY_LANE_HELD, and an older owner file does not say which it was.
    // The token is a random UUID, so neither name can match a process that is not this owner's.
    if (now && stopHolders(now.token, graceMs(), [HELD_ENV, LIGHT_ENV]).left > 0) return false;
    const tombstone = `${lock}.${randomUUID()}.stale`;
    try {
      renameSync(lock, tombstone);
    } catch {
      return false;
    }
    rmSync(tombstone, { recursive: true, force: true });
    if (process.env.HEAVY_LANE_TRACE) appendFileSync(process.env.HEAVY_LANE_TRACE, `reclaimed ${seen ?? "orphan"}\n`);
    return true;
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/** One attempt to take `lock`. Returns the handle, or null when it is held (a stale holder is reclaimed for the next try). */
export function tryAcquire(lock: string, meta: Partial<Owner> = {}): LockHandle | null {
  const got = install(lock, meta);
  if (got) return got;
  const owner = readOwner(lock);
  if (isStale(lock, owner)) reclaim(lock, owner?.token ?? null);
  return install(lock, meta);
}

/** Release only a lock this handle owns. Returns whether anything was freed. */
export function release(handle: LockHandle | null | undefined): boolean {
  if (!handle || typeof handle.token !== "string") return false;
  if (readOwner(handle.path)?.token !== handle.token) return false;
  const tombstone = `${handle.path}.${randomUUID()}.released`;
  try {
    renameSync(handle.path, tombstone);
  } catch {
    return false;
  }
  // Between the check and the rename the lock could only have changed if we were judged stale: the tombstone then
  // holds someone else's token, and we have just removed it. Put it back (it fails when a third owner took the path).
  if (readOwner(tombstone)?.token !== handle.token) {
    try {
      renameSync(tombstone, handle.path);
    } catch {
      /* the path is taken again: nothing safe to do but leave the tombstone */
    }
    return false;
  }
  rmSync(tombstone, { recursive: true, force: true });
  return true;
}

export async function acquireAsync(lock: string, opts: { pollMs?: number; maxWaitMs: number; what: string }): Promise<LockHandle> {
  const started = Date.now();
  for (;;) {
    const h = tryAcquire(lock);
    if (h) return h;
    if (Date.now() - started > opts.maxWaitMs) throw new Error(`${opts.what} stayed locked (${lock}) for ${Math.round(opts.maxWaitMs / 1000)} s`);
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 500));
  }
}

/** True when this process, or the process that started it, already holds the heavy lane. */
function alreadyHeld(env: NodeJS.ProcessEnv): boolean {
  const token = env[HELD_ENV];
  return !!token && readOwner(lanePath(env))?.token === token;
}

/** True when the process tree already holds a light slot, or the heavy lane (which covers everything it starts). */
function lightHeld(env: NodeJS.ProcessEnv): boolean {
  if (alreadyHeld(env)) return true;
  const token = env[LIGHT_ENV];
  return !!token && lightPaths(env).some((p) => readOwner(p)?.token === token);
}

/** The git checkout (worktree) the process runs in: the nearest folder upward holding `.git`, else the working directory. */
export function worktreeOf(cwd = process.cwd()): string {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) return cwd;
  }
}

/** Words kept from a command line as they are: subcommands and flags that carry nothing typed by a person. */
const SAFE_WORDS = new Set([
  "run", "related", "watch", "dev", "list", "bench", "test", "build", "lint", "check", "format", "preview",
  "-b", "--build", "--run", "--watch", "--no-watch", "--watch=false", "--coverage", "-u", "--update", "--headed", "--ui", "--debug", "--passWithNoTests",
]);
/** Flags whose value is a name, not text a person typed (a project, a level, a count): kept with their value when it looks like one. */
const SAFE_VALUED = new Set(["--project", "--diagnostic-level", "--max-diagnostics", "--mode", "--reporter", "--workers", "-j", "--shard", "--browser"]);
const SAFE_VALUE = /^[\w./-]{1,40}$/;

/**
 * What the lane's holder, waiter and history files (and `npm run lane`) say a command was: its name and only the allowlisted
 * subcommands and options, never the rest of its arguments (a `-t` filter, a file path, a `-e` script can hold anything a
 * person typed). What was left out is counted. `args[0]` is the program or script; inside node_modules it is named by its package.
 */
export function describeCommand(args: readonly string[]): string {
  const [program = "?", ...rest] = args;
  const inModules = program.split(/[\\/]node_modules[\\/]/).at(-1)!;
  const parts = inModules === program ? [path.basename(program)] : inModules.split(/[\\/]/);
  const name = parts[0] === ".bin" ? parts[1] : parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
  const kept: string[] = [];
  let left = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const [flag, value] = a.split("=", 2) as [string, string | undefined];
    if (SAFE_WORDS.has(a)) kept.push(a);
    else if (SAFE_VALUED.has(flag) && value !== undefined && SAFE_VALUE.test(value)) kept.push(a);
    else if (SAFE_VALUED.has(a) && i + 1 < rest.length && SAFE_VALUE.test(rest[i + 1])) kept.push(a, rest[++i]);
    else left++;
  }
  return [name || "?", ...kept, ...(left ? [`(+${left} more)`] : [])].join(" ");
}

/** This process's command, as describeCommand tells it, for the record. */
function commandLine(): string {
  return describeCommand(process.argv.slice(1));
}

export interface RunRecord {
  /** When the lane was taken (ISO). */
  at: string;
  kind: "heavy" | "light";
  command: string;
  worktree: string;
  waitedMs: number;
  heldMs: number;
}

/** A record lock older than this was left by a writer that died mid-write (a write takes milliseconds): it is taken over. */
const RECORD_LOCK_STALE_MS = 5_000;

/**
 * Append one line, then keep only the last `limit`. Append and trim run under a short lock (`<file>.lock`, a directory):
 * a trim renames a trimmed copy over the file, and an append that landed between its read and its rename would be lost.
 * A lock left by a writer that died is taken over after RECORD_LOCK_STALE_MS; the record must never fail or stall a run,
 * so a writer that still cannot get it after twice that appends without trimming (the next writer trims).
 */
export function appendRecord(file: string, rec: RunRecord, limit = RECORD_LIMIT): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    return; /* the record must never fail a run */
  }
  const lock = `${file}.lock`;
  const until = Date.now() + 2 * RECORD_LOCK_STALE_MS;
  let locked = false;
  while (!locked && Date.now() < until) {
    try {
      mkdirSync(lock);
      locked = true;
    } catch {
      if (ageMs(lock) > RECORD_LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
      else sleepSync(5);
    }
  }
  try {
    appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    if (!locked) return;
    chmodSync(file, 0o600); // a record made before it was created 0600
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    if (lines.length > limit) {
      const tmp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(tmp, `${lines.slice(-limit).join("\n")}\n`, { mode: 0o600 });
      renameSync(tmp, file);
    }
  } catch {
    /* the record must never fail a run */
  } finally {
    if (locked) rmSync(lock, { recursive: true, force: true });
  }
}

export function readRecords(file: string): RunRecord[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as RunRecord];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

export interface Waiter {
  pid: number;
  since: number;
  kind: "heavy" | "light";
  command: string;
  worktree: string;
}

/** Waiters that are still running (a waiter killed outright leaves its file; it is swept here). */
export function readWaiters(env: NodeJS.ProcessEnv = process.env): Waiter[] {
  const dir = waitingPath(env);
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Waiter[] = [];
  for (const n of names) {
    try {
      const w = JSON.parse(readFileSync(path.join(dir, n), "utf8")) as Waiter;
      if (alive(w.pid)) out.push(w);
      else rmSync(path.join(dir, n), { force: true });
    } catch {
      /* unreadable or just removed */
    }
  }
  return out.sort((a, b) => a.since - b.since);
}

interface TakeOptions {
  signals?: boolean;
  /** The command run under the take (program first), when it is not this process's own; recorded through describeCommand. */
  args?: readonly string[];
}

/**
 * Take a lane for this process and everything it starts; release it when the process exits. Blocks (polling) while others
 * hold it. The heavy lane is one lock; the light counter is several, and the first free slot is taken.
 * `signals: false` installs no SIGINT/SIGTERM handler: a host with its own shutdown (Vitest) must not be cut short by
 * process.exit; it frees the lane from its teardown, and a lane left by a killed host is reclaimed as stale.
 */
function take(kind: "heavy" | "light", env: NodeJS.ProcessEnv, label: string, opts: TakeOptions): () => boolean {
  const locks = kind === "heavy" ? [lanePath(env)] : lightPaths(env);
  const envName = kind === "heavy" ? HELD_ENV : LIGHT_ENV;
  const command = opts.args ? describeCommand(opts.args) : commandLine();
  const worktree = worktreeOf();
  const meta = { kind, command, worktree } as const;
  const started = Date.now();
  let said = false;
  let waitFile: string | null = null;
  let h: LockHandle | null = null;
  try {
    for (;;) {
      for (const lock of locks) {
        h = tryAcquire(lock, meta);
        if (h) break;
      }
      if (h) break;
      if (Date.now() - started > 45 * 60_000) throw new Error(`Another ${kind} run has held ${locks[0]} for 45 minutes. If none is running, delete that folder and try again.`);
      if (!said) {
        process.stderr.write(
          kind === "heavy"
            ? `Another heavy run (browser, smoke or Worker tests) is in progress on this machine; ${label} is waiting for it (app/scripts/heavy-lane.ts).\n`
            : `${locks.length} light runs (typecheck, lint, build, unit tests) are already in progress on this machine; ${label} is waiting for one to finish (app/scripts/heavy-lane.ts).\n`,
        );
        said = true;
        try {
          mkdirSync(waitingPath(env), { recursive: true, mode: 0o700 });
          waitFile = path.join(waitingPath(env), `${process.pid}-${randomUUID()}.json`);
          writeFileSync(waitFile, JSON.stringify({ pid: process.pid, since: Date.now(), ...meta } satisfies Waiter), { mode: 0o600 });
        } catch {
          waitFile = null;
        }
      }
      sleepSync(pollMs(env));
    }
  } finally {
    if (waitFile) rmSync(waitFile, { force: true });
  }
  const mine: LockHandle = h;
  const acquiredAt = Date.now();
  const waitedMs = acquiredAt - started;
  env[envName] = mine.token;
  const finish = (): boolean => {
    // The hold ends as the release starts: read after it, the next holder could already have taken the lock, and the
    // record would show two holds of one lock overlapping by a millisecond.
    const heldMs = Date.now() - acquiredAt;
    const freed = release(mine);
    if (freed) appendRecord(recordPath(env), { at: new Date(acquiredAt).toISOString(), kind, command, worktree, waitedMs, heldMs });
    return freed;
  };
  // Ownership lasts until the owned tree has stopped (audit R7): on a signal or an exit, end every process still carrying
  // this lane's token (SIGTERM, SIGKILL after the grace) and wait for it, and only then release. One that will not die
  // keeps the lane held: this process is gone either way, so the next run reclaims it (its pid is dead) and finishes the job.
  // `release` checks the token, so a lock that already names a successor is left alone (and it is then not recorded twice).
  let finished = false;
  const stopTreeThenFree = () => {
    if (finished) return false; // a signal's process.exit runs the exit handler again: one bounded wait is enough
    finished = true;
    if (stopHolders(mine.token, graceMs(env), envName).left > 0) return false;
    return finish();
  };
  process.on("exit", stopTreeThenFree);
  if (opts.signals !== false) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        stopTreeThenFree();
        process.exit(130); // the exit handler runs once more: the tree is gone and the lock freed, so it does nothing
      });
    }
  }
  return () => {
    finished = true;
    return finish();
  };
}

/**
 * Take the host-wide heavy lane (one at a time) for this process and everything it starts; release it when the process
 * exits. Returns the release, or null when nothing was taken (CI, HEAVY_LANE=off, or the process tree already holds it).
 */
export function takeLane(env: NodeJS.ProcessEnv = process.env, label = "heavy run", opts: TakeOptions = {}): (() => boolean) | null {
  if (env.CI || env.HEAVY_LANE === "off" || env.E2E_QUEUE === "off" || alreadyHeld(env)) return null;
  return take("heavy", env, label, opts);
}

/**
 * Take one of the light counter's slots (two at a time on this machine): `tsc -b`, lint, `vite build` and Vitest runs are
 * not heavy enough to run one at a time, but started by many worktrees at once they overload the machine (roadmap R.3).
 * Skipped like the heavy lane (CI, HEAVY_LANE=off) and when this process tree already holds a slot or the heavy lane.
 */
export function takeLight(env: NodeJS.ProcessEnv = process.env, label = "light run", opts: TakeOptions = {}): (() => boolean) | null {
  if (env.CI || env.HEAVY_LANE === "off" || env.E2E_QUEUE === "off" || env.HEAVY_LANE_LIGHT === "off" || lightHeld(env)) return null;
  return take("light", env, label, opts);
}
