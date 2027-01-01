/**
 * What every pull request says about itself: fix or feature (roadmap O.12), its title, its branch and the AI used
 * (decided 2027-01-01). The rules are written in CONTRIBUTING.md.
 *
 * The check fails a pull request when:
 *   - it carries neither the `fix` nor the `feature` label, or both;
 *   - it is a `feature` that changes the app's screens or components (a non-test file under app/src/) and adds no
 *     `useSwitch(` call there, so nothing keeps the feature off until its release.
 * A pull request that changes nothing under app/src/ (docs, workflows, scripts, the Worker) still needs a label, and
 * either label passes.
 *
 * It also fails when the title is not a plain sentence of at most 72 characters (it becomes the commit on `main` and a line
 * of the release notes), or when no box is ticked under "AI used". A branch named another way is only a warning: renaming
 * a branch closes its pull request. Bots and release pull requests are not checked for these.
 *
 * Before opening one, from app/: `npm run pr:check -- --title "..." --body-file body.md --label fix` (the branch is read
 * from git; `--branch` names another). It asks GitHub nothing.
 *
 * `scripts/pr-kind.ts` is run by the `PR gate` job (.github/workflows/pull-request.yml) with REPO, PR_NUMBER and a
 * GH_TOKEN. It reads the pull request's current labels and changed files from the API (not the event, whose labels are
 * stale on a re-run), so it needs no checkout of the pull request's code. Exit 1 prints what to do. The job runs the base
 * branch's copy on its own, so this file imports only Node's own modules.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

export type ChangedFile = { filename: string; /** The diff, as the API gives it; missing for a binary or very large file. */ patch?: string };
export type Kind = { ok: boolean; kind: "fix" | "feature" | null; problems: string[] };

const SRC = /^app\/src\//;
const TEST = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^|\/)(__tests__|__mocks__)\//;
const CODE = /\.[cm]?[jt]sx?$/;
/** The switch files: the list of switches (shared) and `useSwitch` (lib). Neither is a page that uses one. */
const REGISTRY = new Set(["app/src/shared/switches.ts", "app/src/lib/switches.ts"]);

/** Files under app/src/ that a person sees or that run in the browser: not tests, not the switch registry. */
export const appFiles = (files: ChangedFile[]): ChangedFile[] => files.filter((f) => SRC.test(f.filename) && CODE.test(f.filename) && !TEST.test(f.filename) && !REGISTRY.has(f.filename));

/** A line the pull request adds (a `+` line of the diff, not the `+++` header) that calls `useSwitch(`. */
const addsSwitch = (patch: string): boolean => patch.split("\n").some((l) => l.startsWith("+") && !l.startsWith("+++") && /\buseSwitch\(/.test(l));

export function checkKind(labels: string[], files: ChangedFile[]): Kind {
  const fix = labels.includes("fix");
  const feature = labels.includes("feature");
  const problems: string[] = [];
  if (fix && feature) {
    problems.push("This pull request has both the `fix` and the `feature` labels. Keep one: a fix changes no screen, layout or flow; anything else, or anything unclear, is a feature (CONTRIBUTING.md). Remove `fix` when unsure.");
  } else if (!fix && !feature) {
    problems.push("This pull request has neither the `fix` nor the `feature` label. Add one: `gh pr edit <number> --add-label fix` or `--add-label feature`, then re-run this check (adding a label does not start one). A fix makes something work as meant with no new screen, layout or flow; anything else, or anything unclear, is a feature (CONTRIBUTING.md).");
  }
  if (feature && !fix) {
    const changed = appFiles(files);
    if (changed.length > 0 && !changed.some((f) => addsSwitch(f.patch ?? ""))) {
      problems.push(
        `This feature changes the app (${changed.map((f) => f.filename).slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""}) but adds no \`useSwitch("<name>")\` call in any of it, so nothing keeps it off until its release. ` +
          "Declare the switch in SWITCHES (app/src/shared/switches.ts) and gate the new page or component with `useSwitch(\"<name>\")` (docs/hosting/releases.md). " +
          "If it really changes no screen, layout or flow, it is a fix: swap the label to `fix`.",
      );
    }
  }
  return { ok: problems.length === 0, kind: fix === feature ? null : fix ? "fix" : "feature", problems };
}

export const TITLE_MAX = 72;
/** A task id ("G.11") at the front of a title. */
const TASK_ID = /^[A-Z]{1,2}\.\d/;
/** One to three words and a colon at the front: "feat:", "fix(app):", "Phase E:", "On the trip:". */
const PREFIX = /^\S+(?: \S+){0,2}:\s/;

/** What is wrong with a pull request's title; empty when it is a plain sentence. */
export function titleProblems(title: string): string[] {
  const t = title.trim();
  const out: string[] = [];
  const length = [...t].length;
  if (length > TITLE_MAX) out.push(`is ${length} characters long, and ${TITLE_MAX} is the most: say the main change and leave the rest to the body`);
  if (TASK_ID.test(t)) out.push("starts with a task id: put it in the body");
  else if (PREFIX.test(t)) out.push("starts with a prefix and a colon: the label says fix or feature, so say what changed");
  else if (!/^[\p{Lu}\p{N}`"'“‘]/u.test(t)) out.push("does not start with a capital letter (a command's name goes in backticks)");
  if (t.endsWith(".")) out.push("ends with a full stop");
  return out;
}

const RELEASE = /^release\/v\d+\.\d+\.\d+$/;
/** What is wrong with a branch's name, or null. `release/v1.2.0` is made by `npm run release`. */
export function branchProblem(branch: string, kind: Kind["kind"] = null): string | null {
  if (RELEASE.test(branch)) return null;
  const named = /^(fix|feature)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.exec(branch)?.[1];
  if (!named) return `The branch \`${branch}\` is not named \`fix/short-name\` or \`feature/short-name\` (lower case, words joined by \`-\`).`;
  return kind && named !== kind ? `The branch \`${branch}\` says ${named}, and the label says ${kind}.` : null;
}

export const FAMILIES = ["anthropic", "openai", "google", "xai"] as const;
export type Family = (typeof FAMILIES)[number];
export type Declared = Family | "other" | "none" | "unknown";
const DECLARED: readonly Declared[] = [...FAMILIES, "other", "none", "unknown"];

/** Where each run of backticks that opens a code span ends, by where it starts. */
function codeSpans(line: string): Map<number, number> {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, size: m[0].length }));
  const next = new Map<number, number>();
  const ends = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    const { at, size } = runs[i];
    const close = next.get(size);
    if (close !== undefined) ends.set(at, close + size);
    next.set(size, at);
  }
  return ends;
}

/** The body's lines as GitHub shows them: without HTML comments and fenced code. */
function shownLines(body: string): string[] {
  const shown: string[] = [];
  let fence = "";
  let inComment = false;
  for (const line of body.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = "";
      continue;
    }
    if (mark && !inComment) {
      fence = mark;
      continue;
    }
    const spans = codeSpans(line);
    const marks = /<!--|`+/g;
    let kept = "";
    let at = 0;
    while (at < line.length) {
      if (inComment) {
        const end = line.indexOf("-->", at);
        if (end < 0) break;
        at = end + 3;
        inComment = false;
        continue;
      }
      marks.lastIndex = at;
      const found = marks.exec(line);
      if (!found) {
        kept += line.slice(at);
        break;
      }
      if (found[0] === "<!--") {
        kept += line.slice(at, found.index);
        // `<!-->` is a whole comment.
        at = found.index + 2;
        inComment = true;
      } else {
        const end = spans.get(found.index) ?? found.index + found[0].length;
        kept += line.slice(at, end);
        at = end;
      }
    }
    shown.push(kept);
  }
  return shown;
}

/** The boxes ticked under "AI used". The gate wants one; the test review picks its reviewer by them (test-review-author.ts). */
export function declaredIn(body: string): Declared[] {
  const ticked = new Set<string>();
  let inSection = false;
  for (const line of shownLines(body)) {
    if (/^ {0,3}#{1,6}\s/.test(line)) inSection = /^ {0,3}#{1,6}\s+ai used\b/i.test(line);
    else if (inSection) {
      const name = /^ {0,3}[-*+] \[[xX]\] +(anthropic|openai|google|xai|other|none|unknown)\b/i.exec(line)?.[1];
      if (name) ticked.add(name.toLowerCase());
    }
  }
  return DECLARED.filter((d) => ticked.has(d));
}

/** `fork`: from another repository, whose branch is its owner's to name. */
export type Said = { title: string; body: string; branch: string; fork: boolean; bot: boolean };

/** The title, the AI used and the branch. Problems fail the check; a warning does not. */
export function checkSaid(p: Said, kind: Kind["kind"] = null): { problems: { about: string; text: string }[]; warnings: string[] } {
  if (p.bot || (!p.fork && RELEASE.test(p.branch) && /^Release v\d/.test(p.title))) return { problems: [], warnings: [] };
  const problems = titleProblems(p.title).map((why) => ({ about: "Title", text: `The title "${p.title}" ${why}. It becomes the commit on main and a line of the release notes (CONTRIBUTING.md, "Names").` }));
  if (declaredIn(p.body).length === 0) problems.push({ about: "AI used", text: 'No box is ticked under "## AI used" in the body. Copy the section from .github/pull_request_template.md and tick every model family that wrote any of it, or None: the test review picks a reviewer from another family.' });
  const branch = p.fork ? null : branchProblem(p.branch, kind);
  return { problems, warnings: branch ? [`${branch} Leave it: renaming a branch closes its pull request. Name the next one that way (CONTRIBUTING.md, "Names").`] : [] };
}

/** A run of pull-request.yml for one head commit, as the guard sees it. */
export type RunInfo = { id: number; createdAt: string; status: string; conclusion: string | null; ranChecks: boolean };
export type JobInfo = { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] };

/**
 * Whether a finished run actually ran the checks (a push, an open or a reopen) and not just the fix-or-feature step (a
 * label change). A code run's `What changed` job (GitHub's runners) or the gate's `Decide what to run` step (the local
 * runner) is not skipped; on a label run both are.
 */
export function ranChecks(jobs: JobInfo[]): boolean {
  return jobs.some(
    (j) =>
      (j.name === "What changed" && j.conclusion !== "skipped") ||
      (j.name === "PR gate" && (j.steps ?? []).some((s) => s.name === "Decide what to run" && s.conclusion !== "skipped")),
  );
}

/**
 * A label change re-runs only the fix-or-feature check, so its `PR gate` is green without having looked at the code.
 * This is what makes that safe: the newest earlier run for the same commit that ran the checks must have passed.
 * `runs` are the other runs of the workflow for the head commit; a run created after this one is ignored.
 */
export function guardLabelRun(runs: RunInfo[], current: { id: number; createdAt: string }): { ok: boolean; message: string } {
  const earlier = runs.filter((r) => r.id !== current.id && r.createdAt <= current.createdAt);
  const unfinished = earlier.filter((r) => r.status !== "completed");
  if (unfinished.length > 0) {
    return { ok: false, message: `Run ${unfinished[0].id} for this commit has not finished (${unfinished[0].status}). Re-run this job once it has: its result decides this pull request, and a label change does not check the code.` };
  }
  const code = earlier.filter((r) => r.ranChecks).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  if (code.length === 0) {
    return { ok: false, message: "No earlier run of the checks for this commit was found, and a label change does not check the code. Push a commit, or re-run the pull request's first checks run, then re-run this job." };
  }
  const last = code[0];
  if (last.conclusion !== "success") {
    return { ok: false, message: `The checks for this commit (run ${last.id}) ended ${last.conclusion ?? "without a result"}. A label change does not check the code again: fix the failure and push, or re-run that run's failed jobs, then re-run this job.` };
  }
  return { ok: true, message: `The checks for this commit passed (run ${last.id}).` };
}

/** A workflow run as the API lists it, with what the guard reads. */
export type ApiRun = { id: number; path: string; status: string; conclusion: string | null; created_at: string; display_title?: string | null; pull_requests?: { number: number }[] | null };

/**
 * Is this run one of pull request `number`'s? Another pull request can have the same head commit (two pull requests from one
 * branch, or into two bases), and its runs must not stand in for this one's. A run lists its pull requests in
 * `pull_requests`; when that list is empty (a pull request from a fork), its title is the proof, since pull-request.yml's
 * `run-name` starts "PR #<number> ".
 */
export function runOfPull(run: ApiRun, number: number): boolean {
  const listed = run.pull_requests ?? [];
  if (listed.length > 0) return listed.some((p) => p.number === number);
  return (run.display_title ?? "").startsWith(`PR #${number} `);
}

/** The runs of pull-request.yml that belong to pull request `number`, out of every run for a head commit. */
export const pullRuns = (all: ApiRun[], number: number): ApiRun[] => all.filter((r) => r.path.startsWith(".github/workflows/pull-request.yml") && runOfPull(r, number));

function gh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** `pr-kind.ts guard`: for a label event, the earlier code run of this pull request for this commit must have passed. */
function guard(repo: string): number {
  const { HEAD_SHA: sha, RUN_ID: runId, PR_NUMBER: number } = process.env;
  if (!sha || !/^[0-9a-f]{40}$/.test(sha) || !runId || !/^\d+$/.test(runId) || !number || !/^\d+$/.test(number)) {
    console.error("pr-kind: set HEAD_SHA, RUN_ID and PR_NUMBER.");
    return 2;
  }
  const all = (JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/actions/runs?head_sha=${sha}&event=pull_request&per_page=100`])) as { workflow_runs: ApiRun[] }[]).flatMap((p) => p.workflow_runs);
  // Only this pull request's runs: another one with the same head commit must not satisfy the guard.
  const mine = pullRuns(all, Number(number));
  const current = mine.find((r) => String(r.id) === runId);
  if (!current) {
    console.error(`::error title=Code run::Run ${runId} was not found among the runs for this commit.`);
    return 1;
  }
  const infos: RunInfo[] = mine
    .filter((r) => r.id !== current.id)
    .map((r) => {
      const jobs = r.status === "completed" ? (JSON.parse(gh(["api", `repos/${repo}/actions/runs/${r.id}/jobs?per_page=100`])) as { jobs: JobInfo[] }).jobs : [];
      return { id: r.id, createdAt: r.created_at, status: r.status, conclusion: r.conclusion, ranChecks: ranChecks(jobs) };
    });
  const result = guardLabelRun(infos, { id: current.id, createdAt: current.created_at });
  if (!result.ok) {
    console.error(`::error title=Code run::${result.message}`);
    return 1;
  }
  console.log(result.message);
  return 0;
}

/** One workflow command: a line break or a `%` in the text would end or garble it, and a title is anyone's text. */
const annotation = (level: "error" | "warning", about: string, text: string): string => `::${level} title=${about}::${text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A")}`;

const LOCAL_USAGE = 'Usage from app/: npm run pr:check -- --title "..." --body-file <file> --label fix|feature [--branch <name>]';

/** `pr-kind.ts local`: the same rules before the pull request is opened, all but the switch a feature needs. */
export function local(args: string[], say: (line: string) => void = (line) => console.log(line)): number {
  let v: { title?: string; "body-file"?: string; label?: string; branch?: string; help?: boolean };
  try {
    v = parseArgs({ args, options: { title: { type: "string" }, "body-file": { type: "string" }, label: { type: "string" }, branch: { type: "string" }, help: { type: "boolean", short: "h" } } }).values;
  } catch (error) {
    say(`${(error as Error).message}\n${LOCAL_USAGE}`);
    return 2;
  }
  if (v.help) {
    say(LOCAL_USAGE);
    return 0;
  }
  if (!v.title || !v["body-file"] || (v.label !== "fix" && v.label !== "feature")) {
    say(LOCAL_USAGE);
    return 2;
  }
  const branch = v.branch ?? execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
  const said = checkSaid({ title: v.title, body: readFileSync(v["body-file"], "utf8"), branch, fork: false, bot: false }, v.label);
  // Nothing is open yet, so the branch can still be renamed: here it counts.
  const name = branchProblem(branch, v.label);
  const wrong = [...said.problems.map((p) => p.text), ...(name ? [`${name} Rename it before you push: git branch -m <new name>.`] : [])];
  for (const line of wrong) say(`- ${line}`);
  if (wrong.length === 0) say("The title, the branch, the label and the AI used are as CONTRIBUTING.md asks.");
  return wrong.length === 0 ? 0 : 1;
}

function main(): number {
  if (process.argv[2] === "local") return local(process.argv.slice(3));
  const repo = process.env.REPO;
  const number = process.env.PR_NUMBER;
  if (process.argv[2] === "guard" && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) return guard(repo);
  if (!repo || !number || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(number)) {
    console.error("pr-kind: set REPO (owner/name) and PR_NUMBER.");
    return 2;
  }
  const pull = JSON.parse(gh(["api", `repos/${repo}/pulls/${number}`])) as { title: string; body: string | null; labels: { name: string }[]; user: { type: string } | null; head: { ref: string; repo: { full_name: string } | null } };
  const labels = pull.labels.map((l) => l.name);
  // --paginate with --slurp gives one array per page.
  const files = (JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${number}/files?per_page=100`])) as ChangedFile[][]).flat();
  const result = checkKind(labels, files);
  const said = checkSaid({ title: pull.title, body: pull.body ?? "", branch: pull.head.ref, fork: pull.head.repo?.full_name !== repo, bot: pull.user?.type === "Bot" }, result.kind);
  for (const w of said.warnings) console.log(annotation("warning", "Branch", w));
  for (const p of result.problems) console.error(annotation("error", "Fix or feature", p));
  for (const p of said.problems) console.error(annotation("error", p.about, `${p.text} Edit it, then re-run this job (an edit does not start one).`));
  if (!result.ok || said.problems.length > 0) return 1;
  console.log(`Labelled ${result.kind}; ${result.kind === "feature" ? "its changed screens and components use a switch (or it changes none)." : "no switch needed."}`);
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(main());
