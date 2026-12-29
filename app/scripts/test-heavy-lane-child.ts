/**
 * A child process for scripts/heavy-lane.test.ts: it contends for the lane through the same entry points the browser
 * suite uses (e2e/run-queue.ts and e2e/plan-trip-lock.ts), in a temporary folder the test points it at. Not a test itself.
 *   hold <log> <ms>   take the lane, log enter/exit around a hold of <ms>
 *   hang <ready>      take the lane, write <ready>, wait to be killed
 *   hang-kids <pids>  take the lane, start a plain child and a detached one in its own group (as Playwright starts its web server), write their pids to <pids> as JSON, wait to be killed
 *   tree <pids> [stubborn]  take the lane, start a child and (in its own group) a grandchild, the child writes both pids to <pids> as JSON; "stubborn": the grandchild ignores SIGTERM
 *   hold-check <log> <pids> take the lane, log one `enter <pid> <ms> <1|0,...>` line saying which of <pids> are still running
 *   plan-foreign     take the plan-trip lock, then free it with no handle and with a foreign one: it must stay held
 *   take <out>        takeLane as a Worker-test session does; write "skipped" (reentrant: HEAVY_LANE_HELD matched) or "took"
 *   vitest-setup <out> run the Vitest globalSetup and its teardown; write what it installed and whether the lane was freed
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { freePlanTrip, takePlanTrip } from "../e2e/plan-trip-lock";
import { waitForTurn } from "../e2e/run-queue";
import { lanePath, readOwner, takeLane } from "./heavy-lane";
import vitestSetup from "./heavy-lane-vitest";
import { stillRunning } from "./test-heavy-lane-proc";

const [mode, a, b] = process.argv.slice(2);
const stamp = (what: string) => `${what} ${process.pid} ${Date.now()}\n`;

if (mode === "hold") {
  waitForTurn();
  appendFileSync(a, stamp("enter"));
  await new Promise((r) => setTimeout(r, Number(b)));
  appendFileSync(a, stamp("exit"));
} else if (mode === "hang") {
  waitForTurn();
  writeFileSync(a, String(process.pid));
  // A timer keeps the process alive until it is killed (a bare never-settling promise lets node exit, and release).
  setInterval(() => {}, 60_000);
} else if (mode === "hang-kids") {
  waitForTurn();
  // Node children, not /bin/sleep: macOS hides the environment of system binaries from `ps`, and real children (node, workerd, browsers) are not.
  const idle = ["-e", "setInterval(() => {}, 1000)"];
  const plain = spawn(process.execPath, idle, { stdio: "ignore" });
  const own = spawn(process.execPath, idle, { stdio: "ignore", detached: true });
  writeFileSync(a, JSON.stringify([plain.pid, own.pid]));
  setInterval(() => {}, 60_000);
} else if (mode === "tree") {
  // Q.5: take the lane, then start a child and (in its own group) a grandchild, as a browser run's server and workers are.
  // With "stubborn" the grandchild ignores SIGTERM, so only SIGKILL stops it. The child writes both pids to <pids>.
  waitForTurn();
  const grand = b === "stubborn" ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" : "setInterval(() => {}, 1000)";
  const middle = `const { spawn } = require("node:child_process"); const g = spawn(process.execPath, ["-e", ${JSON.stringify(grand)}], { detached: true, stdio: "ignore" }); require("node:fs").writeFileSync(process.argv[1], JSON.stringify([process.pid, g.pid])); setInterval(() => {}, 1000)`;
  spawn(process.execPath, ["-e", middle, a], { stdio: "ignore" });
  setInterval(() => {}, 60_000);
} else if (mode === "hold-check") {
  // Q.5: contend for the lane, and on entering record which pids of <pids> are still running (1) or stopped (0).
  waitForTurn();
  // Running, not merely present: a stopped orphan stays a zombie until init reaps it (test-heavy-lane-proc.ts).
  const alive = (JSON.parse(readFileSync(b, "utf8")) as number[]).map((pid) => (stillRunning(pid) ? 1 : 0));
  appendFileSync(a, `enter ${process.pid} ${Date.now()} ${alive.join(",")}\n`);
} else if (mode === "take") {
  const free = takeLane(process.env, "a child");
  writeFileSync(a, free ? "took" : "skipped");
  free?.();
} else if (mode === "vitest-setup") {
  const before = { SIGINT: process.listenerCount("SIGINT"), SIGTERM: process.listenerCount("SIGTERM") };
  const teardown = vitestSetup();
  // Real evidence of a held lane: the lock folder exists and its owner token is a non-empty string equal to the exported one.
  // (With no lane and no token both sides are undefined, so comparing them alone proves nothing: audit C2, H.21.)
  const token = readOwner(lanePath())?.token;
  const held = existsSync(lanePath()) && typeof token === "string" && token.length > 0 && token === process.env.HEAVY_LANE_HELD;
  const added = { SIGINT: process.listenerCount("SIGINT") - before.SIGINT, SIGTERM: process.listenerCount("SIGTERM") - before.SIGTERM };
  teardown?.();
  writeFileSync(a, JSON.stringify({ held, added, freedByTeardown: !existsSync(lanePath()) && readOwner(lanePath()) === null }));
} else if (mode === "plan-foreign") {
  const mine = await takePlanTrip();
  freePlanTrip(undefined as never);
  freePlanTrip({ path: mine.path, token: "not-the-owner" });
  const outcome = await Promise.race([takePlanTrip().then(() => "STOLEN"), new Promise((r) => setTimeout(() => r("STILL_HELD"), 1500))]);
  process.stdout.write(`${outcome}\n`);
  process.exit(0);
}
