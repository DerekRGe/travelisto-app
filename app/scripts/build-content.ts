/**
 * Turns the planning repo (markdown + CSV) into JSON the web app reads.
 *
 *   npm run content          -> writes public/content/{content,pages,private,family}.json
 *   npm run validate         -> same checks, writes nothing, exits 1 on errors
 *
 * Both paths build the family file and check it against its contract before anything is written.
 *
 * Three steps: read the plan folder into a `PlanSource` (scripts/plan-folder.ts), run the date checks on it (scripts/date-checks.ts, a
 * wrapper that adds file line numbers to the pure checks in src/shared/plan/date-checks.ts), then `buildPlan` (src/shared/plan/build.ts:
 * all the validation and rendering, no files). The Worker runs the last step, with the same checks, on the trip's own tables.
 *
 * The steps are `buildContent`, which the command and the tests (scripts/validate-gates.test.ts, scripts/data.ts) both call.
 */
import "./use-trip-settings"; // first: installs the plan folder's trip.json before the modules below are evaluated
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { familyProblems } from "../src/shared/family-plan";
import { buildPlan, formatCounts } from "../src/shared/plan/build";
import { runDateChecks } from "./date-checks";
import { SEED_PEOPLE } from "../src/test/seed-people";
import { contentRoot, FIXTURE_ROOT, readTripSettings } from "./content-root";
import { tripSettings } from "../src/shared/trip-settings";
import { gitCommit, readPlanFolder } from "./plan-folder";

const APP = path.resolve(import.meta.dirname, "..");

export interface BuildOptions {
  /** The plan folder. */
  repo: string;
  /** Where the files go. */
  out: string;
  /** Same checks, writes nothing. */
  checkOnly: boolean;
  /** Advisory date checks fail too (mandatory ones always do: docs/date-consistency.md). */
  strict: boolean;
}

/** Where a build's messages go: the console for the command, a list for a caller that runs `buildContent` in its own process. */
export interface BuildOutput {
  log: (line: string) => void;
  warn: (line: string) => void;
  error: (line: string) => void;
}

const consoleOutput: BuildOutput = { log: (l) => console.log(l), warn: (l) => console.warn(l), error: (l) => console.error(l) };

/**
 * What the command line asks for. TRIP_REPO points at another copy of the plan (scripts/data.test.ts uses a temporary one);
 * TRIP_CONTENT_ROOT does the same for any other plan (TRIP_REPO wins when both are set); with neither, the plan is fixtures/trips/lisbon-porto
 * (scripts/content-root.ts). CONTENT_OUT writes somewhere else (scripts/validate-gates.test.ts).
 */
export function optionsFromProcess(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv, cwd: string = process.cwd()): BuildOptions {
  return {
    repo: contentRoot(env),
    // A relative CONTENT_OUT is read from `cwd`: where the command was started, or `app/` for a caller that used to start it there (scripts/data.ts).
    out: env.CONTENT_OUT ? path.resolve(cwd, env.CONTENT_OUT) : path.join(APP, "public", "content"),
    checkOnly: argv.includes("--check"),
    strict: argv.includes("--strict"),
  };
}

/** Builds (or only checks) the plan. Returns false after saying what is wrong when it is invalid; nothing is written then. */
export function buildContent(o: BuildOptions, say: BuildOutput = consoleOutput): boolean {
  // The settings in this process are the ones of the plan it was started for (scripts/use-trip-settings.ts), and modules
  // loaded since have read them. Another plan's dates and time zone cannot be swapped in for one call, so a plan with
  // other settings is refused instead of being checked against the wrong ones.
  if (JSON.stringify(readTripSettings(o.repo)) !== JSON.stringify(tripSettings()))
    throw new Error(`${o.repo} has other trip settings (trip.json) than the plan this process was started for: start the command for that plan (TRIP_CONTENT_ROOT=${o.repo}).`);
  const rel = (p: string) => path.relative(o.repo, p).split(path.sep).join("/");
  const source = readPlanFolder(o.repo);
  const result = buildPlan(source, {
    generatedAt: new Date().toISOString(),
    commit: gitCommit(o.repo),
    dateReport: runDateChecks(o.repo, source),
    strict: o.strict,
    // The repo's own made-up trip names the sample accounts (src/test/seed-people.ts), so every person field of it is checked against them. A real
    // plan folder is built with no roster: only the shape is checked, and the Worker checks who is on the trip at check and publish.
    ...(o.repo === FIXTURE_ROOT ? { people: new Set(SEED_PEOPLE.map((p) => p.id)) } : {}),
  });
  for (const w of result.warnings) say.warn(w);
  const errors = [...result.errors];

  // The Spanish copy is made at deploy (scripts/translate-content.ts, same check); a local one could still ship.
  const esFamily = path.join(o.out, "es-MX", "family.json");
  if (fs.existsSync(esFamily))
    errors.push(...familyProblems(JSON.parse(fs.readFileSync(esFamily, "utf8"))).map((p) => `es-MX family plan (delete ${rel(esFamily)} or rerun npm run translate): ${p}`));

  if (errors.length || !result.files) {
    say.error(`\n✗ Content validation failed (${errors.length}):\n  ` + errors.join("\n  ") + "\n");
    return false;
  }
  const counts = formatCounts(result.counts);
  if (o.checkOnly) {
    say.log(`✓ Content valid: ${counts}`);
    return true;
  }
  fs.mkdirSync(o.out, { recursive: true });
  fs.writeFileSync(path.join(o.out, "content.json"), result.files.content);
  fs.writeFileSync(path.join(o.out, "pages.json"), result.files.pages);
  fs.writeFileSync(path.join(o.out, "private.json"), result.files.private);
  // Served in place of content.json to family members (worker/assets.ts).
  fs.writeFileSync(path.join(o.out, "family.json"), result.files.family);
  say.log(`✓ Content built: ${counts}`);
  return true;
}

// Run as a command (`tsx scripts/build-content.ts`), not when something imports it.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!buildContent(optionsFromProcess())) process.exit(1);
}
