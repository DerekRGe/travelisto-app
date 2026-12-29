/**
 * Vitest globalSetup for the `worker` and `trip-db` projects: a Worker-test session starts workerd and is heavy, so locally
 * it takes the host-wide lane (scripts/heavy-lane.ts) and runs one session at a time. The projects of one run share this
 * process, so the first takes it and the others see HEAVY_LANE_HELD. CI is one job per machine and skips it.
 * Run inside a browser run, it sees that run's token and does not wait (no deadlock).
 *
 * The lane is freed by the teardown this returns, and no signal handler is installed: Vitest handles SIGINT/SIGTERM itself
 * and must finish its shutdown (stopping workerd); a process.exit from here would cut it short. If Vitest is killed
 * outright, its lane is reclaimed as stale (its pid is gone).
 */
import { takeLane, takeLight } from "./heavy-lane.ts";

export default function setup(): (() => void) | void {
  const free = takeLane(process.env, "this Worker-test session", { signals: false });
  if (free) return () => void free();
}

/** The part of Vitest's plugin context this needs: its resolved config. */
interface VitestContext {
  vitest: { config: { watch: boolean } };
}

/**
 * A Vitest run, whichever project its files are in, takes one slot of the light counter (scripts/heavy-lane.ts, roadmap R.3),
 * so `npm test`, `npx vitest related` and `npx vitest run <file>` all queue. A watch-mode run takes nothing: it stays open for
 * hours and would hold the slot the whole time.
 *
 * Which it is comes from Vitest's own resolved config (`vitest.config.watch`), not from guessing at the command line: Vitest
 * decides it from the subcommand, `--run`/`--watch` (`vitest run --watch` watches), and a default that depends on the terminal,
 * CI and whether an AI agent started it (`vitest related` with no `--run` watches in a person's terminal and runs once for an agent).
 * The hook runs in Vitest's main process, once per project, before any test starts; the first takes the slot and the others
 * see HEAVY_LANE_LIGHT_HELD (which the workers inherit). vitest.config.ts puts it at the root, and every inline project
 * inherits it (Vitest 5). No signal handler is installed, as for the Worker-test session above.
 * A run inside a lane holder's tree (a browser run, a `scripts/lane-run.ts` step) already has its turn and takes nothing.
 */
export function lightLanePlugin(env: NodeJS.ProcessEnv = process.env) {
  return {
    name: "trip-engine:light-lane",
    configureVitest({ vitest }: VitestContext): void {
      if (!vitest.config.watch) takeLight(env, "this Vitest run", { signals: false });
    },
  };
}
