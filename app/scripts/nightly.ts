/**
 * What the nightly browser run decides and reports (roadmap T.11; .github/workflows/browser-tests.yml runs each part as a step).
 *
 *   node scripts/nightly.ts due                                   is a full run due on this branch? Writes run= and last_run=
 *   node scripts/nightly.ts skipped <report> <previous> <out>     which tests every project skipped, and since when
 *   node scripts/nightly.ts report failed|passed <report> <out>   open the issue or add to it; on a pass, say so on an open one
 *
 * Due: a nightly run is skipped when a full run of the branch's head commit has already finished there. A full run is one whose
 * report shows the suite ran to its end, with tests passing or failing: the workflow marks it with the step FULL_STEP. A run that
 * was cancelled, timed out, could not start its server or never reached the suite does not count, so the next night tries again.
 * That also makes up a night the runner was off. A run started by hand is always due. When GitHub cannot be read the run is due: a
 * wasted run costs runner minutes, a missed one hides a failure.
 *
 * Skipped: the run's Playwright JSON report names the tests that every project skipped. <out> records, for each, the first day of
 * the present unbroken stretch, carried over from the last full run's copy (<previous>, an artifact of that run). A test skipped
 * for LONG_SKIP_DAYS or more is listed in the run's summary and in the issue. With no earlier copy every stretch starts today.
 * When the suite did not run to its end nothing is recorded, so the stretches of the last full run stand.
 * The summary also names the tests that passed only on a retry, which a passing night reports nowhere else.
 *
 * Report: runs in a job of its own, from a fresh checkout, with the browser job's report as a file: the token that writes issues is
 * never in a job that ran the tests. One open issue, found by its title among those this workflow opened. A failing night opens it or adds a comment; a passing night adds a comment to an
 * open one and leaves closing it to whoever answered the failures (docs/development/testing.md, "A failing nightly test").
 *
 * Plain Node runs this file before anything is installed, so it imports nothing but Node's own modules and uses only syntax Node
 * can strip. It prints test titles and file names, never a test's error text or anything a page showed.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The name of the workflow step that runs only when the suite ran to its end. A run with this step passed is a full run that finished. */
export const FULL_STEP = "A full run finished";
export const WORKFLOW = "browser-tests.yml";
export const ISSUE_TITLE = "The nightly browser tests failed";
export const LONG_SKIP_DAYS = 14;
/** How many of the branch's latest runs are read to find the last full one, when the head commit has none. */
const RUNS_READ = 100;
/** The most tests one list in the issue names; the run's page has the rest. */
const LIST_MAX = 40;

export type WorkflowRun = { id: number; head_sha: string; html_url: string; created_at: string };
export type Step = { name: string; conclusion: string | null };
export type Listed = { id: string; where: string; title: string; project: string };
export type Night = { failed: Listed[]; flaky: Listed[]; skippedEverywhere: Listed[] };
export type Since = Record<string, string>;
export type Gh = (args: string[], input?: string) => { ok: boolean; out: string };

/** The first run in the list, other than this one, that was a full run that finished (its step `mark` passed). `stepsOf` is asked in the list's order. */
export async function firstFullRun(runs: WorkflowRun[], thisRun: number, stepsOf: (id: number) => Step[] | Promise<Step[]>, mark: string = FULL_STEP): Promise<WorkflowRun | undefined> {
  for (const run of runs) {
    if (run.id === thisRun) continue;
    if ((await stepsOf(run.id)).some((s) => s.name === mark && s.conclusion === "success")) return run;
  }
  return undefined;
}

type Report = { suites?: Suite[]; errors?: unknown[]; stats?: { expected?: number; unexpected?: number; flaky?: number } };

/** True when the report shows the suite ran to its end: some test ran, and nothing failed outside the tests (the server starting, say). */
export const suiteRan = (report: Report | null): boolean =>
  report !== null && (report.errors ?? []).length === 0 && (report.stats?.expected ?? 0) + (report.stats?.unexpected ?? 0) + (report.stats?.flaky ?? 0) > 0;

/** A run by hand is always due. A nightly one is due unless the last full run was of this very commit. */
export const isDue = (nightly: boolean, sha: string, last: WorkflowRun | undefined): boolean => !nightly || last?.head_sha !== sha;

type Spec = { title: string; file: string; line: number; tests: { projectName: string; status: string }[] };
type Suite = { title: string; specs?: Spec[]; suites?: Suite[] };

/** Reads Playwright's JSON report: what failed, what passed only on a retry, and what every project skipped. */
export function readNight(report: { suites?: Suite[] }): Night {
  const night: Night = { failed: [], flaky: [], skippedEverywhere: [] };
  const walk = (suite: Suite, path: string[]): void => {
    for (const spec of suite.specs ?? []) {
      const id = [spec.file, ...path, spec.title].join(" › ");
      const listed = (project: string): Listed => ({ id, where: `${spec.file}:${spec.line}`, title: spec.title, project });
      for (const t of spec.tests) {
        if (t.status === "unexpected") night.failed.push(listed(t.projectName));
        if (t.status === "flaky") night.flaky.push(listed(t.projectName));
      }
      if (spec.tests.length > 0 && spec.tests.every((t) => t.status === "skipped")) night.skippedEverywhere.push(listed(spec.tests.map((t) => t.projectName).join(", ")));
    }
    // A file's own suite is titled with its path, which the spec already carries.
    for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  };
  for (const file of report.suites ?? []) walk(file, []);
  return night;
}

/** Tonight's stretches: a test still skipped keeps its first day, a newly skipped one starts today, and the rest drop out. */
export const carrySkips = (previous: Since | null, skippedNow: string[], today: string): Since =>
  Object.fromEntries([...new Set(skippedNow)].sort().map((id) => [id, previous?.[id] && previous[id] <= today ? previous[id] : today]));

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The tests whose stretch is LONG_SKIP_DAYS or longer, with the day each began. */
export const longSkipped = (since: Since, today: string): { id: string; since: string }[] =>
  Object.entries(since).filter(([, day]) => daysBetween(day, today) >= LONG_SKIP_DAYS).map(([id, day]) => ({ id, since: day }));

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const list = (items: string[]): string[] => (items.length > LIST_MAX ? [...items.slice(0, LIST_MAX), `- and ${items.length - LIST_MAX} more: see the run`] : items);
const line = (t: Listed): string => `- \`${t.where}\` ${t.title} (${t.project})`;

/** One night's part of the issue: the first night's is the issue's body, each later one a comment. */
export function nightText(o: { outcome: "failed" | "passed"; day: string; sha: string; runUrl: string; night: Night | null; long: { id: string; since: string }[] }): string {
  const out = [`**${o.day}, commit ${o.sha.slice(0, 7)}** ([the run](${o.runUrl}))`, ""];
  if (o.outcome === "passed") out.push("The full suite passed. Close this issue once each earlier failure has its answer: the app fixed, or the test fixed or deleted.");
  else if (!o.night) out.push("The run failed before the suite finished, so there is no list of tests. Read the run's log.");
  else if (o.night.failed.length === 0) out.push("No test failed, but the run did: read the run's log for the step that stopped it.");
  else out.push(`${plural(o.night.failed.length, "test", "tests")} failed:`, ...list(o.night.failed.map(line)));
  if (o.night?.flaky.length) out.push("", `${plural(o.night.flaky.length, "test", "tests")} passed only on a retry:`, ...list(o.night.flaky.map(line)));
  if (o.long.length) out.push("", `Skipped in every project for ${LONG_SKIP_DAYS} days or more:`, ...list(o.long.map((t) => `- ${t.id} (since ${t.since})`)));
  return out.join("\n");
}

export const ISSUE_INTRO = [
  "The full browser suite runs every night (`.github/workflows/browser-tests.yml`). Each failing night adds a comment here.",
  "A failing test gets one of two answers: the app is fixed, or the test is fixed or deleted. It is never parked as skipped (`docs/development/testing.md`).",
].join("\n");

/** Who the workflow's token opens issues as, in gh's words. No person's login can hold a slash. */
export const REPORTER = "app/github-actions";

/**
 * Adds to the workflow's open issue of this title, or opens one when `mayOpen`. Never adds to one a person opened with the same
 * title: on a public repository anyone can. Returns what it did.
 */
export function fileIssue(gh: Gh, issue: { title: string; intro: string; text: string; mayOpen: boolean }): "opened" | "added" | "nothing" {
  const found = gh(["issue", "list", "--state", "open", "--search", `"${issue.title}" in:title author:${REPORTER}`, "--json", "number,title,author", "--limit", "20"]);
  if (!found.ok) throw new Error(`Could not list the open issues: ${found.out}`);
  const open = (JSON.parse(found.out || "[]") as { number: number; title: string; author: { login: string } }[]).filter((i) => i.title === issue.title && i.author.login === REPORTER).sort((a, b) => a.number - b.number)[0];
  if (open) {
    const added = gh(["issue", "comment", String(open.number), "--body-file", "-"], issue.text);
    if (!added.ok) throw new Error(`Could not add to issue ${open.number}: ${added.out}`);
    return "added";
  }
  if (!issue.mayOpen) return "nothing";
  const made = gh(["issue", "create", "--title", issue.title, "--body-file", "-"], `${issue.intro}\n\n${issue.text}`);
  if (!made.ok) throw new Error(`Could not open the issue: ${made.out}`);
  return "opened";
}

/** The browser night's issue: a failing night opens it or adds to it; a passing one only adds to an open one. */
export const fileNight = (gh: Gh, outcome: "failed" | "passed", text: string): "opened" | "added" | "nothing" =>
  fileIssue(gh, { title: ISSUE_TITLE, intro: ISSUE_INTRO, text, mayOpen: outcome === "failed" });

const say = (text: string): void => void process.stdout.write(`${text}\n`);
const today = (): string => new Date().toISOString().slice(0, 10);
const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
};
export const realGh: Gh = (args, input) => {
  // GH_REPO names the repository for gh whatever folder the step runs in.
  const r = spawnSync("gh", args, { encoding: "utf8", input, env: { ...process.env, GH_REPO: process.env.GH_REPO ?? process.env.GITHUB_REPOSITORY } });
  return { ok: r.status === 0, out: (r.status === 0 ? r.stdout : r.stderr || String(r.error ?? "")).trim() };
};
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: this command runs inside the browser-tests workflow.`);
  return value;
};
const output = (lines: string): void => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
};

/**
 * The full run to compare with, asked of GitHub through `gh`: the head commit's own when it has one, else the newest of any
 * commit. Only flags every `gh` has: the runner image's is older than a developer's (2026-12-05: it has no `--slurp`).
 */
export async function findLastFull(gh: Gh, o: { repo: string; branch: string; sha: string; thisRun: number }): Promise<WorkflowRun | undefined> {
  const list = `repos/${o.repo}/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(o.branch)}&status=completed&per_page=${RUNS_READ}`;
  const ask = (args: string[]): string => {
    const r = gh(args);
    if (!r.ok) throw new Error(r.out);
    return r.out;
  };
  const stepsOf = (id: number): Step[] => JSON.parse(ask(["api", `repos/${o.repo}/actions/runs/${id}/jobs`, "--jq", "[.jobs[].steps[]?]"])) as Step[];
  /** Every page's runs, one compact JSON object a line, newest first. */
  const runs = (url: string, pages: boolean): WorkflowRun[] =>
    ask(["api", ...(pages ? ["--paginate"] : []), url, "--jq", ".workflow_runs[] | {id, head_sha, html_url, created_at}"]).split("\n").filter(Boolean).map((line) => JSON.parse(line) as WorkflowRun);
  // First the runs of this very commit, oldest first: after a commit's full run every later night is a skipped run, so however
  // long the quiet stretch, the full run is among the first few asked about.
  const ofHead = await firstFullRun(runs(`${list}&head_sha=${o.sha}`, true).reverse(), o.thisRun, stepsOf);
  // None of this commit: the newest full run of any commit, whose record of skipped tests this run carries on.
  return ofHead ?? (await firstFullRun(runs(list, false), o.thisRun, stepsOf));
}

async function due(): Promise<void> {
  const nightly = process.env.NIGHTLY === "true";
  const repo = need("GITHUB_REPOSITORY");
  const branch = need("GITHUB_REF_NAME");
  const sha = need("GITHUB_SHA");
  let last: WorkflowRun | undefined;
  try {
    last = await findLastFull(realGh, { repo, branch, sha, thisRun: Number(process.env.GITHUB_RUN_ID) });
  } catch (error) {
    say(`Could not read the earlier runs (${(error instanceof Error ? error.message : String(error)).split("\n")[0]}): running the suite.`);
  }
  const run = isDue(nightly, sha, last);
  output(`run=${run}\nlast_run=${last?.id ?? ""}\n`);
  if (!last) say(`No full run has finished on ${branch} among its last ${RUNS_READ} runs.`);
  else say(`The last full run that finished on ${branch} was of ${last.head_sha.slice(0, 7)}, started ${last.created_at}: ${last.html_url}`);
  say(run ? (nightly ? `${branch} is at ${sha.slice(0, 7)}: running the suite.` : "Started by hand: running the suite.") : `No commit on ${branch} since then: nothing new to test, and no browser starts.`);
}

function skipped(reportFile: string, previousDir: string, outFile: string): void {
  const raw = readJson<Report>(reportFile);
  if (!suiteRan(raw)) {
    output("full=false\n");
    say("The suite did not run to its end (no report, no test run, or a failure outside the tests): this is not a full run. Nothing is recorded, and the next night tries this commit again.");
    return;
  }
  output("full=true\n");
  const night = readNight(raw ?? {});
  const previous = readJson<{ since: Since }>(join(previousDir, "skipped.json"))?.since ?? null;
  const since = carrySkips(previous, night.skippedEverywhere.map((t) => t.id), today());
  writeFileSync(outFile, `${JSON.stringify({ since }, null, 2)}\n`);
  const long = longSkipped(since, today());
  const summary = [
    `Tests every project skipped tonight: ${night.skippedEverywhere.length}${previous ? "" : " (no earlier record: each stretch starts today)"}.`,
    ...(long.length ? [`Skipped in every project for ${LONG_SKIP_DAYS} days or more:`, ...long.map((t) => `- ${t.id} (since ${t.since})`)] : [`None has been skipped for ${LONG_SKIP_DAYS} days.`]),
    // A passing night files nothing, so the summary is where a test that needed a retry shows.
    ...(night.flaky.length ? ["", `${plural(night.flaky.length, "test", "tests")} passed only on a retry:`, ...list(night.flaky.map(line))] : []),
  ].join("\n");
  say(summary);
  for (const t of long) say(`::warning title=Skipped for ${LONG_SKIP_DAYS} days::${t.id} has been skipped in every project since ${t.since}. Fix it or delete it.`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
}

function report(outcome: string, reportFile: string, sinceFile: string): void {
  if (outcome !== "failed" && outcome !== "passed") throw new Error("report takes failed or passed.");
  const raw = readJson<Report>(reportFile);
  const text = nightText({
    outcome,
    day: today(),
    sha: need("GITHUB_SHA"),
    runUrl: `${process.env.GITHUB_SERVER_URL ?? "https://github.com"}/${need("GITHUB_REPOSITORY")}/actions/runs/${need("GITHUB_RUN_ID")}`,
    night: suiteRan(raw) && raw ? readNight(raw) : null,
    long: longSkipped(readJson<{ since: Since }>(sinceFile)?.since ?? {}, today()),
  });
  const did = fileNight(realGh, outcome, text);
  say(did === "opened" ? `Opened the issue "${ISSUE_TITLE}".` : did === "added" ? `Added to the open issue "${ISSUE_TITLE}".` : "The suite passed and no issue is open: nothing to add.");
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === "due" && rest.length === 0) await due();
    else if (command === "skipped" && rest.length === 3) skipped(rest[0], rest[1], rest[2]);
    else if (command === "report" && rest.length === 3) report(rest[0], rest[1], rest[2]);
    else throw new Error("Usage: node scripts/nightly.ts due | skipped <report> <previous-dir> <out> | report failed|passed <report> <skipped-file>");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
