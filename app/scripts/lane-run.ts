/**
 * Run one command behind the light counter (scripts/heavy-lane.ts, roadmap R.3): at most two of `tsc -b`, lint and
 * `vite build` run at once on this machine, from every worktree. Usage, in a package.json script:
 *   node --import tsx scripts/lane-run.ts <label> -- <command> [arguments]
 * Arguments `npm run <script> -- ...` adds come after the command's own, as with any script. The exit code is the command's.
 * CI skips the counter (one job per machine), as does HEAVY_LANE_LIGHT=off. A process tree that already holds a slot or the
 * heavy lane (a browser run that builds the app) runs the command at once, so a nested take never waits on its own parent.
 * `npm run dev` and `preview` do not come through here: a server that runs for hours would hold a slot the whole time.
 */
import { spawn } from "node:child_process";
import { takeLight } from "./heavy-lane";

const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
if (dash < 1 || dash === argv.length - 1) {
  process.stderr.write("Usage: node --import tsx scripts/lane-run.ts <label> -- <command> [arguments]\n");
  process.exit(2);
}
const label = argv.slice(0, dash).join(" ");
const [cmd, ...args] = argv.slice(dash + 1);

// The record names the command and its allowlisted options only (describeCommand), never the arguments a person typed.
takeLight(process.env, label, { args: argv.slice(dash + 1) });

// Asynchronous, so this process's own SIGINT/SIGTERM handler (which ends the command's tree and frees the slot) can run.
const child = spawn(cmd, args, { stdio: "inherit", env: process.env });
child.on("error", (e) => {
  process.stderr.write(`lane-run: could not start ${cmd}: ${e.message}\n`);
  process.exit(127);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 + (signal === "SIGINT" ? 2 : 15) : 1)));
