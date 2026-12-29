/**
 * The heavy lane and the plan-trip lock, tested with real node processes in a temporary folder (no browsers; never the
 * real lane). Roadmap H.4, audit findings C2, C3, C4.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lanePath, readOwner, reclaim, release, tryAcquire } from "./heavy-lane";
import { stillRunning } from "./test-heavy-lane-proc";

const APP = path.resolve(import.meta.dirname, "..");
const CHILD = path.join(import.meta.dirname, "test-heavy-lane-child.ts");
// Node itself with tsx as a loader: one process, so killing it kills the lock's owner (the tsx CLI would start a second one and orphan it).
const TSX_LOADER = path.join(APP, "node_modules/tsx/dist/loader.mjs");

const IDLE = ["-e", "setInterval(() => {}, 1000)"];
/**
 * Stopped: gone, or a zombie not yet reaped. Not `process.kill(pid, 0)`, which succeeds on a zombie: a stopped orphan waits
 * for init to reap it, and on a busy runner the test's next line can come first (test-heavy-lane-proc.ts).
 */
const gone = (pid: number) => !stillRunning(pid);
let dir: string;
let kids: ChildProcess[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "heavy-lane-test-"));
  kids = [];
});
afterEach(() => {
  for (const k of kids) k.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

/** TMPDIR moves the old queue's lock too; HEAVY_LANE_DIR and PLAN_TRIP_LOCK_DIR move the new ones. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, HEAVY_LANE_DIR: path.join(dir, "lane"), PLAN_TRIP_LOCK_DIR: path.join(dir, "plan.lock"), HEAVY_LANE_POLL_MS: "100" };
  delete e.CI;
  delete e.HEAVY_LANE_HELD;
  delete e.E2E_QUEUE_HELD;
  return { ...e, ...extra }; // after the deletes, so a test can hand a child the holder's token
}
function child(args: string[], extra: Record<string, string> = {}) {
  const p = spawn(process.execPath, ["--import", pathToFileURL(TSX_LOADER).href, CHILD, ...args], { env: env(extra), stdio: ["ignore", "pipe", "pipe"] });
  kids.push(p);
  let out = "";
  let err = "";
  p.stdout!.on("data", (d) => (out += d));
  p.stderr!.on("data", (d) => (err += d));
  const done = new Promise<number | null>((r) => p.on("exit", (code) => r(code)));
  return { p, done, out: () => out, err: () => err };
}
const until = async (what: string, cond: () => boolean, ms = 20_000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const events = (log: string) =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => l.split(" "))
    .map(([what, pid, t]) => ({ what, pid, t: Number(t) }));
/** No `enter` before the previous holder's `exit`. */
function serialized(log: string, holders: number) {
  const ev = events(log);
  expect(ev.filter((e) => e.what === "enter")).toHaveLength(holders);
  expect(ev.filter((e) => e.what === "exit")).toHaveLength(holders);
  let open = 0;
  for (const e of ev) {
    open += e.what === "enter" ? 1 : -1;
    expect(open).toBeLessThanOrEqual(1);
  }
}

describe("the lane between processes", () => {
  it("never lets two contenders hold it at once", async () => {
    const log = path.join(dir, "log");
    const runs = [0, 1, 2, 3].map(() => child(["hold", log, "400"]));
    for (const r of runs) expect(await r.done).toBe(0);
    serialized(log, 4);
  }, 60_000);

  it("reclaims the lock of a killed owner, once, however many are waiting", async () => {
    const ready = path.join(dir, "ready");
    const owner = child(["hang", ready]);
    await until("the owner to take the lane", () => existsSync(ready));
    const dead = readOwner(path.join(dir, "lane"))!.token;
    owner.p.kill("SIGKILL");
    await owner.done;
    const log = path.join(dir, "log");
    const trace = path.join(dir, "trace");
    const runs = [0, 1, 2, 3, 4].map(() => child(["hold", log, "300"], { HEAVY_LANE_TRACE: trace }));
    for (const r of runs) expect(await r.done).toBe(0);
    serialized(log, 5);
    // Exactly one reclaim, of the killed owner's lock: no waiter removed a live holder's lock.
    expect(readFileSync(trace, "utf8").trim().split("\n")).toEqual([`reclaimed ${dead}`]);
  }, 90_000);


  it("ends a SIGKILLed holder's children (plain and in their own group) before the next run proceeds, and no one else's", async () => {
    const pidsFile = path.join(dir, "pids");
    const owner = child(["hang-kids", pidsFile]);
    await until("the holder to start its children", () => existsSync(pidsFile));
    const kidPids = JSON.parse(readFileSync(pidsFile, "utf8")) as number[];
    // Bystanders that must survive: an unrelated process in its own group, and one in the test's group.
    const bystanders = [spawn(process.execPath, IDLE, { env: env(), detached: true, stdio: "ignore" }), spawn(process.execPath, IDLE, { env: env(), stdio: "ignore" })];
    kids.push(...bystanders);
    // While the holder is alive, a waiter does not touch its children.
    const log = path.join(dir, "log");
    const next = child(["hold", log, "50"]);
    await new Promise((r) => setTimeout(r, 1_500));
    expect(kidPids).not.toHaveLength(0);
    for (const pid of kidPids) expect(gone(pid)).toBe(false);
    owner.p.kill("SIGKILL"); // the holder dies; its children are reparented and keep running
    await owner.done;
    expect(await next.done).toBe(0);
    // The waiter proceeded only after the reclaim ended them (it has exited, so they were gone at its "enter" at the latest).
    expect(kidPids).not.toHaveLength(0);
    for (const pid of kidPids) expect(gone(pid), `child ${pid} outlived the reclaim`).toBe(true);
    for (const b of bystanders) expect(gone(b.pid!)).toBe(false);
    serialized(log, 1);
  }, 60_000);

  it("a holder's children are gone when the next acquirer's tryAcquire returns, not merely eventually", async () => {
    const pidsFile = path.join(dir, "pids2");
    const owner = child(["hang-kids", pidsFile]);
    await until("the holder to start its children", () => existsSync(pidsFile));
    const kidPids = JSON.parse(readFileSync(pidsFile, "utf8")) as number[];
    owner.p.kill("SIGKILL");
    await owner.done;
    expect(kidPids).not.toHaveLength(0);
    for (const pid of kidPids) expect(gone(pid)).toBe(false);
    const got = tryAcquire(path.join(dir, "lane")); // this process is the next acquirer
    expect(got).not.toBeNull();
    expect(kidPids).not.toHaveLength(0);
    for (const pid of kidPids) expect(gone(pid)).toBe(true);
    expect(release(got)).toBe(true);
  }, 30_000);

  it("takes over a lock directory that has no owner file once it is old (a crash between mkdir and the pid write)", async () => {
    for (const orphan of [path.join(dir, "lane"), path.join(dir, "trip-engine-e2e.lock")]) {
      mkdirSync(orphan);
      const old = new Date(Date.now() - 60_000);
      utimesSync(orphan, old, old);
    }
    const log = path.join(dir, "log");
    expect(await child(["hold", log, "50"]).done).toBe(0);
    serialized(log, 1);
  }, 30_000);

  it("a child of the holder skips the wait while the lock still holds the holder's token, and not after", async () => {
    const lock = lanePath({ HEAVY_LANE_DIR: path.join(dir, "lane") });
    const holder = tryAcquire(lock)!; // this test process holds the lane, as a browser run would
    expect(tryAcquire(lock)).toBeNull();

    // A child it starts, with the token exported: takeLane returns at once without taking anything.
    const inside = path.join(dir, "inside");
    const kid = child(["take", inside], { HEAVY_LANE_HELD: holder.token });
    expect(await kid.done).toBe(0);
    expect(readFileSync(inside, "utf8")).toBe("skipped");
    expect(kid.err()).not.toContain("is waiting");
    expect(readOwner(lock)?.token).toBe(holder.token); // still the holder's

    // The holder releases and another run takes the lane: a child still carrying the old token must wait its turn.
    expect(release(holder)).toBe(true);
    const other = tryAcquire(lock)!;
    const late = path.join(dir, "late");
    const stale = child(["take", late], { HEAVY_LANE_HELD: holder.token });
    await until("the child to say it is waiting", () => stale.err().includes("is waiting"));
    await new Promise((r) => setTimeout(r, 1_000));
    expect(existsSync(late)).toBe(false);
    expect(readOwner(lock)?.token).toBe(other.token);
    expect(release(other)).toBe(true);
    expect(await stale.done).toBe(0);
    expect(readFileSync(late, "utf8")).toBe("took");
    expect(existsSync(lock)).toBe(false); // and it released on its way out
  }, 30_000);
});

/**
 * Q.5 (audit R7): a signal to the holder must not free the lane while its child and grandchild still run. The contender
 * records, at the moment it enters, which of their pids are alive; it must see none. The lock is in a temporary folder.
 */
describe("a signal to the holder (Q.5)", () => {
  const spawned: number[] = [];
  afterEach(() => {
    // Only pids this test started (its holder's child and grandchild), in case a test failed before they were stopped.
    for (const pid of spawned.splice(0)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone */
      }
    }
  });
  const tree = async (kind: "plain" | "stubborn") => {
    const pidsFile = path.join(dir, `pids-${kind}`);
    const holder = child(["tree", pidsFile, kind], { HEAVY_LANE_GRACE_MS: "600" });
    await until("the holder's child and grandchild to start", () => existsSync(pidsFile));
    const pids = JSON.parse(readFileSync(pidsFile, "utf8")) as number[];
    spawned.push(...pids);
    for (const pid of pids) expect(gone(pid), `pid ${pid} should be running`).toBe(false);
    return { holder, pids, pidsFile };
  };

  it.each([
    ["SIGTERM", "plain"],
    ["SIGINT", "plain"],
    ["SIGTERM", "stubborn"],
    ["SIGINT", "stubborn"],
  ] as const)("%s with a %s grandchild: a waiting contender enters only after the whole tree has stopped", async (signal, kind) => {
    const { holder, pids, pidsFile } = await tree(kind);
    const log = path.join(dir, "log");
    const contender = child(["hold-check", log, pidsFile]);
    await until("the contender to queue behind the holder", () => contender.err().includes("is waiting"));
    holder.p.kill(signal);
    expect(await holder.done).toBe(130);
    expect(await contender.done).toBe(0);
    const [enter] = events(log);
    expect(enter.what).toBe("enter");
    const aliveAtEntry = readFileSync(log, "utf8").trim().split(" ")[3];
    expect(aliveAtEntry, "the child and the grandchild were still running when the contender entered").toBe("0,0");
    expect(pids).not.toHaveLength(0);
    for (const pid of pids) expect(gone(pid)).toBe(true);
  }, 60_000);

  it("the lane stays held for as long as the tree runs: the holder exits only after the tree is gone", async () => {
    const { holder, pids } = await tree("stubborn");
    holder.p.kill("SIGTERM");
    await holder.done;
    expect(pids).not.toHaveLength(0);
    for (const pid of pids) expect(gone(pid), `pid ${pid} outlived the holder`).toBe(true);
    expect(existsSync(path.join(dir, "lane"))).toBe(false); // and then the lane was freed
  }, 60_000);

  it("a holder whose lock was replaced by a successor frees nothing and stops only its own tree", async () => {
    const { holder, pids } = await tree("plain");
    const lock = path.join(dir, "lane");
    rmSync(lock, { recursive: true }); // as if it had been judged stale and reclaimed...
    const successor = tryAcquire(lock)!; // ...and a new owner (this live process) took the lane
    const bystander = spawn(process.execPath, IDLE, { env: env(), stdio: "ignore" });
    kids.push(bystander);
    holder.p.kill("SIGTERM");
    expect(await holder.done).toBe(130);
    expect(readOwner(lock)?.token).toBe(successor.token);
    expect(gone(bystander.pid!)).toBe(false);
    expect(pids).not.toHaveLength(0);
    for (const pid of pids) expect(gone(pid)).toBe(true);
    expect(release(successor)).toBe(true);
  }, 60_000);
});

describe("stale recovery checks the recorded owner is really gone (Q.5)", () => {
  const write = (lock: string, owner: object) => {
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, "owner.json"), JSON.stringify(owner));
  };

  it("a recycled pid (alive, but a different process than the one recorded) does not keep the lane for ever", () => {
    const lock = path.join(dir, "lane");
    write(lock, { token: "old-owner", pid: process.pid, startedAt: 0, pidStart: "Thu Dec  25 00:00:00 1970" });
    const got = tryAcquire(lock);
    expect(got).not.toBeNull();
    expect(got!.token).not.toBe("old-owner");
    expect(release(got)).toBe(true);
  });

  it("the same process (same recorded start) is a live owner and is never reclaimed", () => {
    const lock = path.join(dir, "lane");
    const mine = tryAcquire(lock)!; // records this process's start
    expect(JSON.parse(readFileSync(path.join(lock, "owner.json"), "utf8")).pidStart).toMatch(/\d{4}/);
    expect(tryAcquire(lock)).toBeNull();
    expect(release(mine)).toBe(true);
  });

  it("an owner file from before start times were recorded still counts as live while its pid is", () => {
    const lock = path.join(dir, "lane");
    write(lock, { token: "legacy", pid: process.pid, startedAt: 0 });
    expect(tryAcquire(lock)).toBeNull();
  });
});

describe("the Vitest globalSetup", () => {
  it("takes the lane, installs no SIGINT/SIGTERM handler (Vitest shuts down itself), and frees it in its teardown", async () => {
    const out = path.join(dir, "setup");
    expect(await child(["vitest-setup", out]).done).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual({ held: true, added: { SIGINT: 0, SIGTERM: 0 }, freedByTeardown: true });
  }, 30_000);
});

describe("reclaiming and releasing", () => {
  const deadOwner = (lock: string, token: string) => {
    mkdirSync(lock, { recursive: true });
    writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ token, pid: 2 ** 22 + 12345, startedAt: 0 }));
  };

  it("two reclaimers of the same stale owner: one removes it, the other finds it gone", () => {
    const lock = path.join(dir, "lane");
    deadOwner(lock, "stale-token");
    expect(reclaim(lock, "stale-token")).toBe(true);
    expect(reclaim(lock, "stale-token")).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });

  it("a slow reclaimer that judged the old owner stale cannot remove the new owner's lock", () => {
    const lock = path.join(dir, "lane");
    deadOwner(lock, "stale-token"); // the slow reclaimer reads this one...
    rmSync(lock, { recursive: true }); // ...a faster one removes it...
    const fresh = tryAcquire(lock)!; // ...and a new owner (this live process) takes the lane
    expect(reclaim(lock, "stale-token")).toBe(false); // now the slow one acts on what it read
    expect(readFileSync(path.join(lock, "owner.json"), "utf8")).toContain(fresh.token);
    expect(release(fresh)).toBe(true);
  });

  it("will not reclaim a live owner even when asked with its token", () => {
    const lock = path.join(dir, "lane");
    const live = tryAcquire(lock)!;
    expect(reclaim(lock, live.token)).toBe(false);
    expect(existsSync(lock)).toBe(true);
  });

  it("release by a handle that does not own the lock frees nothing", () => {
    const lock = path.join(dir, "lane");
    const live = tryAcquire(lock)!;
    expect(release(undefined)).toBe(false);
    expect(release({ path: lock, token: "someone-else" })).toBe(false);
    expect(existsSync(lock)).toBe(true);
    expect(release(live)).toBe(true);
    expect(release(live)).toBe(false); // a second release of the same handle: already gone
  });

  it("the plan-trip teardown cannot free a lock it never took", async () => {
    const run = child(["plan-foreign"]);
    expect(await run.done).toBe(0);
    expect(run.out().trim()).toBe("STILL_HELD");
  }, 30_000);
});
