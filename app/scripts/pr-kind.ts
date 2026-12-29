/**
 * Fix or feature on every pull request (roadmap O.12). The rule is written in CONTRIBUTING.md.
 *
 * The check fails a pull request when:
 *   - it carries neither the `fix` nor the `feature` label, or both;
 *   - it is a `feature` that changes the app's screens or components (a non-test file under app/src/) and adds no
 *     `useSwitch(` call there, so nothing keeps the feature off until its release.
 * A pull request that changes nothing under app/src/ (docs, workflows, scripts, the Worker) still needs a label, and
 * either label passes.
 *
 * `scripts/pr-kind.ts` is run by the `PR gate` job (.github/workflows/pull-request.yml) with REPO, PR_NUMBER and a
 * GH_TOKEN. It reads the pull request's current labels and changed files from the API (not the event, whose labels are
 * stale on a re-run), so it needs no checkout of the pull request's code. Exit 1 prints what to do.
 */
import { execFileSync } from "node:child_process";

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

function main(): number {
  const repo = process.env.REPO;
  const number = process.env.PR_NUMBER;
  if (process.argv[2] === "guard" && repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) return guard(repo);
  if (!repo || !number || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(number)) {
    console.error("pr-kind: set REPO (owner/name) and PR_NUMBER.");
    return 2;
  }
  const labels = (JSON.parse(gh(["api", `repos/${repo}/pulls/${number}`])) as { labels: { name: string }[] }).labels.map((l) => l.name);
  // --paginate with --slurp gives one array per page.
  const files = (JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${repo}/pulls/${number}/files?per_page=100`])) as ChangedFile[][]).flat();
  const result = checkKind(labels, files);
  if (!result.ok) {
    for (const p of result.problems) console.error(`::error title=Fix or feature::${p}`);
    return 1;
  }
  console.log(`Labelled ${result.kind}; ${result.kind === "feature" ? "its changed screens and components use a switch (or it changes none)." : "no switch needed."}`);
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(main());
