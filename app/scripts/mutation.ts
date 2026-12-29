/**
 * Mutation testing on what changed (roadmap V.7; .github/workflows/mutation.yml runs each part as a step). Stryker changes the
 * code a little at a time (a "mutant") and runs the tests: a mutant no test fails on has survived, and names code the tests do
 * not check.
 *
 *   node scripts/mutation.ts select <plan.json>          what to mutate tonight. Writes due=
 *   node scripts/mutation.ts run <plan.json> <out-dir>   mutate it; writes <out-dir>/result.json and state.json
 *   node scripts/mutation.ts report <result.json>        put the survivors in the issue (ISSUE_TITLE)
 *   node scripts/mutation.ts file <file>...              by hand: mutate these files and print the survivors (npm run mutation)
 *
 * What: the files of AREAS that changed between the commit of the last night that finished (a run whose step DONE_STEP passed)
 * and this one, less tests, test helpers, generated files, files that hold only types and files since deleted. With no such night,
 * or when its commit is not in the checkout, the changes of the last FIRST_DAYS days.
 *
 * Cap: at most MAX_LINES lines of source a night. Files left from an earlier night come first, then the smallest, so the most
 * files are covered. A file left out is named in the report and carried to the next night. A night stopped for time leaves its files
 * first in line and halves the next night's cap, down to one file alone; a file too slow even alone is set aside, named, until it
 * changes. So a slow file never holds up the rest. A night that ends in time doubles the cap again, up to MAX_LINES.
 *
 * Scores: killed (or timed out) mutants out of all that could be scored, per area. state.json keeps each file's latest counts,
 * so an area's score covers every file measured so far, and a history line for each night (roadmap V.8 reads both). There is
 * no floor: a low score never fails a night. Stryker failing, running out of time or leaving no report does, and the report says
 * the night measured nothing, never that nothing survived. The one run that ends well with no report is the one Stryker had
 * nothing to try in (its log says which): files with no mutant, or files no test imports, which the report names.
 *
 * A mutant in code that runs once, when its file loads (a constant, a table), is not tried: Stryker would have to run every test
 * for it. On the first night 77 such mutants of 1,013 took most of the 75 minutes, and nothing was measured. The report counts them.
 *
 * select and report run before, or without, any installed package, so this file imports only Node's own modules and its
 * neighbours that do the same, and uses only syntax Node can strip.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { takeLane } from "./heavy-lane.ts";
import { fileIssue, firstFullRun, type Gh, realGh, type Step, type WorkflowRun } from "./nightly.ts";

export const WORKFLOW = "mutation.yml";
/** The workflow step a night has only when it finished: its commit is where the next night starts from. */
export const DONE_STEP = "The mutation run finished";
/** The artifact that carries state.json from a finished night to the next. */
export const RECORD = "mutation-record";
export const ISSUE_TITLE = "Surviving mutants from the nightly mutation test";
export const ISSUE_INTRO = [
  "Mutation testing runs every night on the files that changed (`.github/workflows/mutation.yml`). A night with a surviving mutant, a file left for later or a run that did not finish adds a comment here. Nothing fails on a score.",
  "A survivor is code a test run did not notice changing: add or sharpen a test, or leave it if the change makes no difference (`docs/development/testing.md`, \"Mutation testing\").",
].join("\n");
export const AREAS = ["src/lib", "src/shared", "src/components/budget", "worker"];
/** Some 1,200 to 1,800 mutants. Measured on 2026-12-29: src/lib/spend-split.ts, 114 lines, 208 mutants, 136 s with two workers. */
export const MAX_LINES = 1000;
/** Below the job's timeout-minutes, so a run that is too long ends with a report of its own. */
export const STRYKER_MINUTES = 75;
export const FIRST_DAYS = 7;
/** The least a night takes after nights stopped for time, before one file goes alone whatever its length. */
const MIN_LINES = 1;
const HISTORY_MAX = 120;
/** The most survivors the issue names; the run's summary and artifact have them all. */
export const LIST_MAX = 100;
export const REPORT_FILE = "reports/mutation/mutation.json";
const LOG_FILE = "stryker.log";

export type Counts = { killed: number; survived: number; noCoverage: number };
export type FileScore = Counts & { date: string; sha: string };
export type Scores = Record<string, number>;
/** `cap`: the lines the next night takes. `tooSlow`: files that ran out of time alone, set aside until they change. */
export type State = { cap: number; tooSlow: string[]; files: Record<string, FileScore>; pending: string[]; history: { date: string; sha: string; night: Scores; carried: Scores }[] };
export type Plan = { sha: string; base: string; why: string; files: string[]; leftOut: string[]; typeOnly: string[]; tooSlow: string[]; state: State };
export type Survivor = { file: string; line: number; mutator: string; replacement: string; noCoverage: boolean };
export type Result = {
  outcome: "measured" | "nothing" | "crashed";
  error: string;
  sha: string;
  base: string;
  why: string;
  files: string[];
  leftOut: string[];
  typeOnly: string[];
  /** The cap in force. */
  cap: number;
  /** Files set aside: too slow even alone. */
  tooSlow: string[];
  /** Files with code to mutate that no test imports: nothing was tried on them. */
  untested: string[];
  survivors: Survivor[];
  /** Mutants that could not be run (a runtime or compile error): neither killed nor survived. */
  errors: number;
  /** Mutants not tried, in code that runs once when its file loads (`ignoreStatic`): in no score. */
  skipped: number;
  night: Scores;
  carried: Scores;
};

export const emptyState = (): State => ({ cap: MAX_LINES, tooSlow: [], files: {}, pending: [], history: [] });
export const areaOf = (file: string): string | undefined => AREAS.find((a) => file.startsWith(`${a}/`));

/** Source the tests are there to check: in an area, and not a test, a test's helper, a fixture or a type declaration. */
export const isSource = (file: string): boolean =>
  areaOf(file) !== undefined &&
  /\.tsx?$/.test(file) &&
  !/\.d\.ts$|\.(test|spec|gen)\.tsx?$/.test(file) &&
  !/(^|\/)(__fixtures__|__mocks__|__snapshots__)\//.test(file) &&
  !/(^|\/)(test-[^/]*|[^/]*-(test-utils|stand-in|harness)\.tsx?)$/.test(file);

export const isGenerated = (text: string): boolean => /@generated|DO NOT EDIT|^\W*(this file is )?(auto-?)?generated (by|from)\b/im.test(text.split("\n", 5).join("\n"));

/** True when nothing is left to run once the types are taken out: only types, imports and re-exports. */
export function isTypeOnly(text: string): boolean {
  let code: string;
  try {
    code = stripTypeScriptTypes(text);
  } catch {
    return false; // JSX, an enum: it has code
  }
  return (
    code
      .replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, " ")
      .replace(/\b(import|export)\s+(\*(\s+as\s+\w+)?|\{[^}]*\}|\w+(\s*,\s*\{[^}]*\})?)\s*from\s*["'][^"']*["']/g, " ")
      .replace(/\bimport\s*["'][^"']*["']|\bexport\s*\{\s*\}/g, " ")
      .replace(/[;\s]/g, "") === ""
  );
}

/** What fits in one night: carried files first, then the smallest. A file larger than the cap goes alone, or it would never run. */
export function capped(files: { file: string; lines: number; carried: boolean }[], maxLines: number = MAX_LINES): { files: string[]; leftOut: string[] } {
  const order = [...files].sort((a, b) => Number(b.carried) - Number(a.carried) || a.lines - b.lines || a.file.localeCompare(b.file));
  const taken: string[] = [];
  const leftOut: string[] = [];
  let total = 0;
  for (const f of order) {
    if (taken.length === 0 || total + f.lines <= maxLines) {
      taken.push(f.file);
      total += f.lines;
    } else leftOut.push(f.file);
  }
  return { files: taken, leftOut };
}

type Git = (args: string[]) => { ok: boolean; out: string };
export type World = { gh: Gh; git: Git; read: (file: string) => string | null; /** A finished night's record; null when the run has none that can be read any more. Any other failure is thrown. */ download: (runId: number) => State | null };

/**
 * The last night of this branch that finished and whose record can still be read: its commit and its state go together, or the files it
 * left for later would be lost. Every run is listed, since a skipped schedule or a run by hand is a run too. An error reading GitHub is
 * thrown: guessing would lose the scores and skip changes.
 */
export async function lastNight(w: Pick<World, "gh" | "download">, o: { repo: string; branch: string; thisRun: number }): Promise<{ run: WorkflowRun; state: State } | undefined> {
  const ask = (args: string[]): string => {
    const r = w.gh(args);
    if (!r.ok) throw new Error(`Could not read the earlier runs: ${r.out}`);
    return r.out;
  };
  const list = `repos/${o.repo}/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(o.branch)}&status=completed&per_page=100`;
  // Not a pull request's run (a fork's may be on a branch of the same name), nor a night the switch was off.
  const only = '.workflow_runs[] | select((.event == "schedule" or .event == "workflow_dispatch") and .conclusion != "skipped") | {id, head_sha, html_url, created_at}';
  let runs = ask(["api", "--paginate", list, "--jq", only])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as WorkflowRun);
  const stepsOf = (id: number): Step[] => JSON.parse(ask(["api", `repos/${o.repo}/actions/runs/${id}/jobs`, "--jq", "[.jobs[].steps[]?]"])) as Step[];
  for (;;) {
    const run = await firstFullRun(runs, o.thisRun, stepsOf, DONE_STEP);
    if (!run) return undefined;
    const state = w.download(run.id);
    if (state) return { run, state };
    runs = runs.slice(runs.indexOf(run) + 1);
  }
}

/** The commit to compare with, and the sentence that says why it is that one. */
export function baseOf(git: Git, last: WorkflowRun | undefined): { base: string; why: string } {
  const has = (sha: string): boolean => git(["cat-file", "-e", `${sha}^{commit}`]).ok;
  // A partial or shallow checkout may not hold it yet: ask for it once.
  if (last && (has(last.head_sha) || (git(["fetch", "--filter=blob:none", "origin", last.head_sha]).ok && has(last.head_sha)))) {
    return { base: last.head_sha, why: `since the last night that finished, at ${last.head_sha.slice(0, 7)}` };
  }
  const older = git(["rev-list", "-1", "--first-parent", `--before=${FIRST_DAYS}.days.ago`, "HEAD"]);
  const base = older.out || git(["rev-list", "--max-parents=0", "HEAD"]).out.split("\n")[0];
  if (!base) throw new Error("Could not find a commit to compare with.");
  const reason = last ? `the last night's commit ${last.head_sha.slice(0, 7)} is not in this repository any more` : "no earlier night has finished and left a record that can be read";
  return { base, why: `${reason}, so the changes of the last ${FIRST_DAYS} days (since ${base.slice(0, 7)})` };
}

export async function plan(w: World, o: { repo: string; branch: string; sha: string; thisRun: number }): Promise<Plan> {
  const last = await lastNight(w, o);
  const state = last?.state ?? emptyState();
  const { base, why } = baseOf(w.git, last?.run);
  const diff = w.git(["diff", "--name-only", "--no-renames", "--diff-filter=AM", "--relative", base, "HEAD", "--", ...AREAS]);
  if (!diff.ok) throw new Error(`Could not list what changed since ${base}: ${diff.out}`);
  const typeOnly: string[] = [];
  const candidates: { file: string; lines: number; carried: boolean }[] = [];
  const changed = diff.out.split("\n").filter(Boolean);
  for (const file of new Set([...state.pending, ...changed])) {
    const text = isSource(file) ? w.read(file) : null;
    if (text === null || isGenerated(text)) continue;
    if (isTypeOnly(text)) typeOnly.push(file);
    else candidates.push({ file, lines: text.split("\n").length, carried: state.pending.includes(file) });
  }
  const tooSlow = state.tooSlow.filter((f) => !changed.includes(f) && w.read(f) !== null);
  return { sha: o.sha, base, why, ...capped(candidates, state.cap), typeOnly, tooSlow, state };
}

type Mutant = { status: string; mutatorName: string; replacement?: string; location: { start: { line: number } } };
export type StrykerReport = { files: Record<string, { mutants: Mutant[] }> };

/** Each file's counts and survivors from Stryker's JSON report. Throws on a report that is not a finished one. */
export function readReport(report: StrykerReport | null): { files: Record<string, Counts>; survivors: Survivor[]; errors: number; skipped: number } {
  if (!report || typeof report.files !== "object" || report.files === null) throw new Error("Stryker left no report.");
  const files: Record<string, Counts> = {};
  const survivors: Survivor[] = [];
  let errors = 0;
  let skipped = 0;
  let scored = 0;
  for (const [file, { mutants }] of Object.entries(report.files)) {
    const counts = { killed: 0, survived: 0, noCoverage: 0 };
    for (const m of mutants) {
      if (m.status === "Killed" || m.status === "Timeout") counts.killed += 1;
      else if (m.status === "Survived" || m.status === "NoCoverage") {
        const noCoverage = m.status === "NoCoverage";
        counts[noCoverage ? "noCoverage" : "survived"] += 1;
        survivors.push({ file, line: m.location.start.line, mutator: m.mutatorName, replacement: m.replacement ?? "", noCoverage });
      } else if (m.status === "RuntimeError" || m.status === "CompileError") errors += 1;
      else if (m.status === "Ignored") skipped += 1;
      else throw new Error(`Stryker's report is not finished: a mutant in ${file} is ${m.status}.`);
    }
    const total = counts.killed + counts.survived + counts.noCoverage;
    if (total > 0) files[file] = counts;
    scored += total;
  }
  if (errors > 0 && scored === 0) throw new Error(`No mutant could be run: all ${errors} ended in an error.`);
  survivors.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return { files, survivors, errors, skipped };
}

/** The percentage killed per area, to one decimal. An area with no mutant has no score. */
export function scores(files: Record<string, Counts>): Scores {
  const out: Scores = {};
  for (const area of AREAS) {
    let killed = 0;
    let total = 0;
    for (const [file, c] of Object.entries(files)) {
      if (areaOf(file) !== area) continue;
      killed += c.killed;
      total += c.killed + c.survived + c.noCoverage;
    }
    if (total > 0) out[area] = Math.round((killed / total) * 1000) / 10;
  }
  return out;
}

/** What tonight leaves behind: the files' latest counts (those still there), what waits, and one more line of history. */
export function carry(state: State, o: { date: string; sha: string; mutated: string[]; files: Record<string, Counts>; leftOut: string[]; tooSlow: string[]; cap: number; exists: (file: string) => boolean }): State {
  const files = Object.fromEntries(Object.entries(state.files).filter(([file]) => !o.mutated.includes(file) && o.exists(file)));
  for (const [file, counts] of Object.entries(o.files)) files[file] = { ...counts, date: o.date, sha: o.sha };
  const night = scores(o.files);
  const history = Object.keys(night).length ? [...state.history, { date: o.date, sha: o.sha, night, carried: scores(files) }].slice(-HISTORY_MAX) : state.history;
  return { cap: o.cap, tooSlow: o.tooSlow, files, pending: o.leftOut, history };
}

const code = (text: string): string => `\`${text.replace(/`/g, "'").replace(/\s+/g, " ").slice(0, 80)}\``;

/** The night in Markdown: the run's summary (every survivor) and the issue's comment (the first LIST_MAX). */
export function resultText(r: Result, runUrl: string, listMax: number = Number.POSITIVE_INFINITY): string {
  // No run to link to: files named by hand.
  const out = runUrl ? [`**${new Date().toISOString().slice(0, 10)}, commit ${r.sha.slice(0, 7)}** ([the run](${runUrl}))`, "", `Compared with ${r.base.slice(0, 7)}: ${r.why}.`] : [];
  if (r.outcome === "crashed") out.push("", "**The mutation run did not finish, so nothing was measured. This is not a night without survivors.** Read the run's log.", "", `${code(r.error)}`);
  else if (r.outcome === "nothing") out.push("", r.files.length === 0 ? "No source file to mutate changed: nothing to do." : "There was no mutant to try.");
  else {
    const areas = AREAS.filter((a) => a in r.carried || a in r.night);
    out.push("", "| Area | Tonight | All files measured so far |", "| --- | --- | --- |", ...areas.map((a) => `| \`${a}\` | ${a in r.night ? `${r.night[a]}%` : "not run"} | ${a in r.carried ? `${r.carried[a]}%` : "none"} |`));
    out.push("", r.survivors.length ? `Surviving mutants: ${r.survivors.length}.` : Object.keys(r.night).length ? "No mutant survived." : "No mutant was scored.");
    out.push(...r.survivors.slice(0, listMax).map((s) => `- \`${s.file}:${s.line}\` ${s.mutator} to ${code(s.replacement || "nothing")}${s.noCoverage ? " (no test runs this line)" : ""}`));
    if (r.survivors.length > listMax) out.push(`- and ${r.survivors.length - listMax} more: see the run's summary`);
    if (r.errors) out.push("", `${r.errors} mutants ended in an error and are in no score.`);
    if (r.skipped) out.push("", `${r.skipped} mutants were not tried and are in no score: they change code that runs once, when its file loads, so each would need every test.`);
  }
  const listed = (title: string, files: string[]): void => void (files.length && out.push("", title, ...files.map((f) => `- \`${f}\``)));
  listed("No test imports these, so nothing was tried on them:", r.untested);
  listed(r.outcome === "crashed" ? "Was to be mutated:" : "Mutated:", r.files);
  listed(`Not mutated, over tonight's cap of ${r.cap} lines (first in line next night):`, r.leftOut);
  listed("Set aside until they change, too slow to finish in a night even alone:", r.tooSlow);
  listed("Not mutated, types only:", r.typeOnly);
  return out.join("\n");
}

/** Whether the night has something for the issue. With no result at all the run broke before it could say anything. */
export const worthFiling = (r: Result | null): boolean => r === null || r.outcome === "crashed" || r.survivors.length > 0 || r.leftOut.length > 0 || r.untested.length > 0;

/** `nothing`: why a run that ended well has no report, from Stryker's log. */
export type Stryker = (files: string[]) => { status: number | null; why: string; timedOut?: boolean; report: StrykerReport | null; nothing?: "no-mutants" | "no-tests" };

export const nothingTried = (log: string): "no-mutants" | "no-tests" | undefined =>
  /Instrumented \d+ source file\(s\) with 0 mutant/.test(log) ? "no-mutants" : /No tests were found/.test(log) ? "no-tests" : undefined;

/**
 * Runs the plan. A crash is a result too, and keeps no state, so the next night takes the same changes again. A night stopped for time
 * would only be stopped again: it keeps a state that takes less the next night (see "Cap" above).
 */
export function measure(p: Plan, stryker: Stryker, o: { date: string; exists: (file: string) => boolean }): { result: Result; state: State | null } {
  const { sha, base, why, files, leftOut, typeOnly, tooSlow } = p;
  const { cap } = p.state;
  const empty: Result = { outcome: "nothing", error: "", sha, base, why, files, leftOut, typeOnly, cap, tooSlow, untested: [], survivors: [], errors: 0, skipped: 0, night: {}, carried: scores(p.state.files) };
  const next = (mutated: string[], counts: Record<string, Counts>): State => carry(p.state, { ...o, sha, mutated, files: counts, leftOut, tooSlow, cap: Math.min(MAX_LINES, cap * 2) });
  const ended = (result: Partial<Result>, state: State): { result: Result; state: State } => ({ result: { ...empty, carried: scores(state.files), ...result }, state });
  if (files.length === 0) return ended({}, next([], {}));
  try {
    const ran = stryker(files);
    if (ran.timedOut) {
      const alone = files.length === 1;
      const aside = alone ? [...tooSlow, files[0]] : tooSlow;
      const state = carry(p.state, { ...o, sha, mutated: [], files: {}, leftOut: alone ? leftOut : [...files, ...leftOut], tooSlow: aside, cap: alone ? cap : Math.max(MIN_LINES, Math.floor(cap / 2)) });
      return ended({ outcome: "crashed", error: `Stryker ${ran.why}.`, tooSlow: aside }, state);
    }
    if (ran.status !== 0) throw new Error(`Stryker ${ran.why}.`);
    if (!ran.report && ran.nothing) return ended({ untested: ran.nothing === "no-tests" ? files : [] }, next(files, {}));
    const read = readReport(ran.report);
    return ended({ outcome: "measured", survivors: read.survivors, errors: read.errors, skipped: read.skipped, night: scores(read.files) }, next(files, read.files));
  } catch (error) {
    return { result: { ...empty, outcome: "crashed", error: error instanceof Error ? error.message : String(error) }, state: null };
  }
}

const say = (text: string): void => void process.stdout.write(`${text}\n`);
const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};
const writeJson = (file: string, value: unknown): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: this command runs inside the mutation workflow.`);
  return value;
};
const runUrl = (): string => `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${process.env.GITHUB_REPOSITORY ?? ""}/actions/runs/${process.env.GITHUB_RUN_ID ?? ""}`;
const summarise = (text: string): void => {
  say(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

/** Stryker as installed here (stryker.config.json). It mutates the files where they are and puts them back when it ends. */
const realStryker: Stryker = (files) => {
  rmSync(REPORT_FILE, { force: true });
  rmSync(LOG_FILE, { force: true });
  const workers = process.env.CI ? Math.min(4, availableParallelism()) : 2;
  const run = spawnSync(process.execPath, ["node_modules/@stryker-mutator/core/bin/stryker.js", "run", "--concurrency", String(workers), "--fileLogLevel", "info", "--mutate", files.join(",")], { stdio: "inherit", timeout: STRYKER_MINUTES * 60_000 });
  // The runner's setup files, written beside the code; it does not always take them away.
  for (const f of readdirSync(".")) if (/^stryker-setup-\d+\.js$/.test(f)) rmSync(f, { force: true });
  const timedOut = (run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  const why = timedOut ? `ran longer than ${STRYKER_MINUTES} minutes and was stopped` : `ended with ${run.status === null ? `signal ${run.signal}` : `exit ${run.status}`}`;
  const log = existsSync(LOG_FILE) ? readFileSync(LOG_FILE, "utf8") : "";
  rmSync(LOG_FILE, { force: true });
  return { status: run.error ? null : run.status, why, timedOut, report: readJson<StrykerReport>(REPORT_FILE), nothing: nothingTried(log) };
};

async function select(planFile: string): Promise<void> {
  const repo = need("GITHUB_REPOSITORY");
  const git: Git = (args) => {
    const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return { ok: r.status === 0, out: (r.status === 0 ? r.stdout : r.stderr || String(r.error ?? "")).trim() };
  };
  const download = (id: number): State | null => {
    const dir = mkdtempSync(join(tmpdir(), "mutation-record-"));
    const got = realGh(["run", "download", String(id), "--repo", repo, "--name", RECORD, "--dir", dir]);
    // Expired or never there, in gh's words. Anything else (GitHub not answering) ends the night: the record may be there tomorrow.
    if (!got.ok && !/no valid artifacts found|no artifact matches/i.test(got.out)) throw new Error(`Could not read the record of run ${id}: ${got.out}`);
    const state = got.ok ? readJson<State>(join(dir, "state.json")) : null;
    if (!state) say(`Run ${id} has no record that can be read: looking at the night before it.`);
    return state;
  };
  const p = await plan({ gh: realGh, git, read: (f) => (existsSync(f) ? readFileSync(f, "utf8") : null), download }, { repo, branch: need("GITHUB_REF_NAME"), sha: need("GITHUB_SHA"), thisRun: Number(process.env.GITHUB_RUN_ID) });
  writeJson(planFile, p);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `due=${p.files.length > 0}\n`);
  say(`Compared with ${p.base.slice(0, 7)}: ${p.why}. ${p.files.length} files to mutate, ${p.leftOut.length} left for later, ${p.typeOnly.length} of types only.`);
}

function run(planFile: string, outDir: string): void {
  const p = readJson<Plan>(planFile);
  if (!p) throw new Error(`No plan at ${planFile}: run select first.`);
  takeLane(process.env, "this mutation run");
  const { result, state } = measure(p, realStryker, { date: new Date().toISOString().slice(0, 10), exists: existsSync });
  writeJson(join(outDir, "result.json"), result);
  if (state) writeJson(join(outDir, "state.json"), state);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `record=${state !== null}\n`);
  if (result.outcome === "measured" && existsSync(REPORT_FILE)) copyFileSync(REPORT_FILE, join(outDir, "mutation.json"));
  summarise(resultText(result, runUrl()));
  if (result.outcome === "crashed") process.exitCode = 1;
}

function report(resultFile: string): void {
  const result = readJson<Result>(resultFile);
  if (!worthFiling(result)) return say("No mutant survived and nothing was left out: nothing to file.");
  const text = result
    ? resultText(result, runUrl(), LIST_MAX)
    : `**${new Date().toISOString().slice(0, 10)}, commit ${need("GITHUB_SHA").slice(0, 7)}** ([the run](${runUrl()}))\n\n**The mutation run did not finish, so nothing was measured. This is not a night without survivors.** Read the run's log.`;
  const did = fileIssue(realGh, { title: ISSUE_TITLE, intro: ISSUE_INTRO, text, mayOpen: true });
  say(did === "opened" ? `Opened the issue "${ISSUE_TITLE}".` : `Added to the open issue "${ISSUE_TITLE}".`);
}

function byHand(files: string[]): void {
  const missing = files.filter((f) => !existsSync(f));
  if (missing.length) throw new Error(`No such file: ${missing.join(", ")}. Give paths from app/, such as src/lib/spend-split.ts.`);
  takeLane(process.env, "this mutation run");
  const p: Plan = { sha: "(working copy)", base: "(by hand)", why: "files named on the command line", files, leftOut: [], typeOnly: [], tooSlow: [], state: emptyState() };
  const { result } = measure(p, realStryker, { date: new Date().toISOString().slice(0, 10), exists: existsSync });
  say(resultText(result, ""));
  if (result.outcome === "crashed") process.exitCode = 1;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "select" && rest.length === 1) await select(rest[0]);
    else if (command === "run" && rest.length === 2) run(rest[0], rest[1]);
    else if (command === "report" && rest.length === 1) report(rest[0]);
    else if (command === "file" && rest.length > 0) byHand(rest);
    else throw new Error("Usage: node scripts/mutation.ts select <plan> | run <plan> <out-dir> | report <result> | file <file>...");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
