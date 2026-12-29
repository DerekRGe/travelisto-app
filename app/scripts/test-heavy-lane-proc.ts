/**
 * For scripts/heavy-lane.test.ts and its child: has a process stopped, as the lane means it? Not a test itself.
 *
 * `process.kill(pid, 0)` succeeds on a zombie, and a stopped process stays one until its parent reaps it. The lane's
 * children are orphans by then (their holder was killed or has exited), so their parent is init, which reaps them when the
 * scheduler gets to it: on a busy Linux runner that is after the next line of a test has run. A zombie runs nothing and holds
 * nothing (no memory, no ports, no files), so it has stopped; the lane promises that, not that the pid is already reaped.
 * Written apart from heavy-lane.ts's own check, so a fault there is not copied into the tests that check it.
 */
import { execFileSync } from "node:child_process";

/** True while `pid` exists and is not a zombie. Throws when `ps` itself fails, rather than guess. */
export function stillRunning(pid: number): boolean {
  let stat: string;
  try {
    stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch (e) {
    if ((e as { status?: number }).status === 1) return false; // ps exits 1 when no process has that pid
    throw e;
  }
  return stat !== "" && !stat.startsWith("Z");
}
