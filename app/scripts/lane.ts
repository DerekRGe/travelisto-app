/**
 * `npm run lane`: who holds the heavy lane and the light counter's slots on this machine, who is waiting, and the last runs
 * (scripts/heavy-lane.ts; roadmap R.6). It only reads; it changes nothing.
 */
import path from "node:path";
import { alive, lanePath, lightPaths, readOwner, readRecords, readWaiters, recordPath } from "./heavy-lane";

const ago = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const short = (p?: string) => (p ? path.basename(p) : "?");

export function laneReport(env: NodeJS.ProcessEnv = process.env, now = Date.now(), recent = 15): string {
  const out: string[] = [];
  const holders = [{ name: "heavy lane", lock: lanePath(env) }, ...lightPaths(env).map((lock, i) => ({ name: `light slot ${i + 1}`, lock }))];
  out.push("Holders");
  for (const { name, lock } of holders) {
    const o = readOwner(lock);
    out.push(
      o && alive(o.pid)
        ? `  ${name}: pid ${o.pid}, ${short(o.worktree)}, held ${ago(now - o.startedAt)}: ${o.command ?? "(command not recorded)"}`
        : `  ${name}: free${o ? " (its holder is gone; the next run clears it)" : ""}`,
    );
  }
  const waiters = readWaiters(env);
  out.push("", "Waiting");
  if (!waiters.length) out.push("  nobody");
  for (const w of waiters) out.push(`  ${w.kind} lane: pid ${w.pid}, ${short(w.worktree)}, waiting ${ago(now - w.since)}: ${w.command}`);
  const runs = readRecords(recordPath(env)).slice(-recent);
  out.push("", `Last ${runs.length} runs (oldest first; waited / held)`);
  if (!runs.length) out.push("  none yet");
  for (const r of runs) out.push(`  ${r.at}  ${r.kind.padEnd(5)}  ${secs(r.waitedMs).padStart(8)} / ${secs(r.heldMs).padStart(8)}  ${short(r.worktree)}: ${r.command}`);
  return `${out.join("\n")}\n`;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("scripts/lane.ts")) process.stdout.write(laneReport());
