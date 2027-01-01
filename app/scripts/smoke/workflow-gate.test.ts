/**
 * What the workflows promise, read from the workflows themselves. The pipeline is four files and one beside it:
 * verify.yml (reusable: check, worker-tests and smoke on GitHub's runners, or the one `local` job on the local runner),
 * deploy.yml (calls Verify and `needs` it; it runs only once the repository variable DEPLOY_ENABLED is "true"),
 * pull-request.yml (a `changes` job, Verify for anything but docs, and the always-present `PR gate` check the main
 * ruleset requires, which does all the work itself on the local runner) and browser-tests.yml (the full e2e run: every night where
 * NIGHTLY_BROWSER_TESTS is "true", and by hand). mutation.yml (mutation testing on what changed) runs by the same switch.
 * Beside the pipeline, test-review-models.yml looks monthly for new models.
 * Two composite actions hold what both runner modes share: .github/actions/pr-scope and .github/actions/verify-local.
 * The release gate is `needs`; the secrets rule is where `secrets.` appears. A small indentation reader, because the
 * repo has no YAML dependency of its own and this file only needs job names, `needs`, job-level `env` and steps.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import { DONE_STEP, RECORD, STRYKER_MINUTES } from "../mutation";
import { FULL_STEP } from "../nightly";
import { ranChecks } from "../pr-kind";
import { CLIENT_ONLY } from "../pr-scope";
import { CONTEXT as REVIEW_STATUS } from "../test-review-gate";
import { ARTIFACT, RECORD_STEP, WORKFLOW as MODELS_WORKFLOW } from "../test-review-models";
import { DEPLOY_POINTER } from "./built-worker";
import { previewConfig } from "./preview-config";

const root = join(import.meta.dirname, "..", "..");
const wf = (file: string) => readFileSync(join(root, "..", ".github", "workflows", file), "utf8");
const verifyYml = wf("verify.yml");
const deployYml = wf("deploy.yml");
const prYml = wf("pull-request.yml");
const e2eYml = wf("browser-tests.yml");
const mutationYml = wf("mutation.yml");
const action = (name: string) => readFileSync(join(root, "..", ".github", "actions", name, "action.yml"), "utf8");
/** A composite action's steps, one string each. */
const actionSteps = (name: string) => action(name).split(/^(?= {4}- )/m).slice(1);
const scopeSteps = actionSteps("pr-scope");
const localSteps = actionSteps("verify-local");
/** The body of a step's `run: |`, without its indentation. */
function script(step: string): string {
  const lines = step.split("\n");
  const body = lines.slice(lines.findIndex((l) => /^\s*(- )?run: \|/.test(l)) + 1);
  const indent = body.find((l) => l.trim())?.search(/\S/) ?? 0;
  const end = body.findIndex((l) => l.trim() !== "" && l.search(/\S/) < indent);
  return (end < 0 ? body : body.slice(0, end)).map((l) => l.slice(indent)).join("\n");
}
/** Every workflow file, read from the directory, so a new one cannot escape the pin and permission rules. */
const ALL_YML: Record<string, string> = Object.fromEntries(
  readdirSync(join(root, "..", ".github", "workflows"))
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((f) => [f, wf(f)]),
);

type Job = { uses: string; lines: string[]; needs: string[]; if: string; jobEnv: string[]; steps: string[] };

function jobs(text: string): Record<string, Job> {
  const body = text.split(/^jobs:$/m)[1].split("\n");
  const out: Record<string, Job> = {};
  let name = "";
  for (const line of body) {
    const m = line.match(/^ {2}([a-z0-9-]+):$/);
    if (m) {
      name = m[1];
      out[name] = { uses: "", lines: [], needs: [], if: "", jobEnv: [], steps: [] };
    } else if (name) out[name].lines.push(line);
  }
  for (const job of Object.values(out)) {
    let section = "";
    let current: string[] | null = null;
    for (const line of job.lines) {
      const key = line.match(/^ {4}([a-z-]+):(.*)$/);
      if (key) {
        section = key[1];
        if (section === "needs") job.needs = key[2].replace(/[[\]\s]/g, "").split(",").filter(Boolean);
        if (section === "if") job.if = key[2].trim();
        if (section === "uses") job.uses = key[2].trim();
        continue;
      }
      if (section === "env") job.jobEnv.push(line);
      if (section === "steps") {
        if (/^ {6}- /.test(line)) {
          current = [line];
          job.steps.push("");
        } else if (current) current.push(line);
        if (current) job.steps[job.steps.length - 1] = current.join("\n");
      }
    }
  }
  return out;
}

const verifyJobs = jobs(verifyYml);
const deployJobs = jobs(deployYml);
const prJobs = jobs(prYml);
const e2eJobs = jobs(e2eYml);
const mutationJobs = jobs(mutationYml);
/** Every job the gate's steps live in, by name (verify.yml's four, the deploy and the e2e run). */
const j: Record<string, Job> = { ...verifyJobs, deploy: deployJobs.deploy, "deploy-tested": deployJobs.tested, e2e: e2eJobs.playwright, "e2e-report": e2eJobs.report, "pr-changes": prJobs.changes, "pr-gate": prJobs.gate };
/** The jobs that test a push or a PR on GitHub's runners. deploy waits for all of them. */
const TESTED = ["check", "worker-tests", "smoke"];
/** The one job that does the work of all three on the local runner. */
const LOCAL = "local";
/** What verify.yml's jobs and its callers' `with` see: the runner mode, and what the caller asked for. */
const verifyRun = (mode: string | undefined, inputs: { unit?: boolean; worker: boolean; smoke: boolean } = { worker: true, smoke: true }) => ({ vars: mode ? { CI_RUNNER_MODE: mode } : {}, inputs: { unit: true, ...inputs } });
/**
 * The fork rule (O.18): a pull request whose branch is in another repository runs on GitHub's runners whatever
 * CI_RUNNER_MODE says. The three expressions every runner choice and per-mode condition uses in the workflows a pull
 * request reaches (pull-request.yml's header shows them).
 */
const FORK_RULE = "(github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository)";
const LOCAL_MODE = "vars.CI_RUNNER_MODE == 'local' && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)";
const HOSTED_MODE = "(vars.CI_RUNNER_MODE != 'local' || github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository)";
/** The workflows a pull request runs: its own, and Verify, which it calls. */
const PR_REACHED = ["pull-request.yml", "verify.yml"];
const REPO = "owner/trip-planner-app";
/** What a pull request's run hands the expressions: the mode, and the repository its branch is in (null: a deleted fork). */
const prRun = (mode: string | undefined, head: string | null) => ({
  ...verifyRun(mode),
  github: { event_name: "pull_request", repository: REPO, event: { action: "synchronize", pull_request: { number: 7, head: { repo: head === null ? null : { full_name: head } } } } },
});
const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts as Record<string, string>;
/** A job's steps with every `npm run x` replaced by what it runs, all the way down. */
function commands(job: Job): string {
  const expand = (text: string, depth = 0): string => (depth > 8 ? text : text.replace(/npm run ([\w:.-]+)/g, (all, name: string) => (scripts[name] ? `(${expand(scripts[name], depth + 1)})` : all)));
  return job.steps.map((s) => expand(s)).join("\n");
}
/** What a job waits for. `verify` is a call to verify.yml, so it stands for every job in that file. */
const closure = (name: string, all: Record<string, Job>): Set<string> =>
  new Set(all[name].needs.flatMap((n) => (all[n]?.uses.endsWith("verify.yml") ? Object.keys(verifyJobs) : [n, ...closure(n, all)])));

/** The `key: value` pairs directly under a nested mapping, read by indentation like `jobs` above. */
function scalars(text: string, ...path: string[]): Record<string, string> {
  const lines = text.split("\n");
  let at = 0;
  let end = lines.length;
  path.forEach((key, depth) => {
    const start = lines.findIndex((line, i) => i >= at && i < end && line === `${" ".repeat(depth * 2)}${key}:`);
    if (start < 0) throw new Error(`No ${path.join(".")} mapping`);
    at = start + 1;
    const next = lines.findIndex((line, i) => i >= at && i < end && /\S/.test(line) && !/^\s*#/.test(line) && line.search(/\S/) <= depth * 2);
    if (next >= 0) end = next;
  });
  const pair = new RegExp(`^ {${path.length * 2}}([\\w-]+): (.+)$`);
  return Object.fromEntries(lines.slice(at, end).flatMap((line) => {
    const m = pair.exec(line);
    return m ? [[m[1], m[2]]] : [];
  }));
}

/**
 * Evaluates the part of GitHub's expression language these workflows route with: literals, context lookups,
 * format(), ==, !=, && and ||, and parentheses. A missing context value is null, and unlike types compare as numbers, as on GitHub.
 */
function evaluate(expression: string, context: Record<string, unknown>): unknown {
  const tokens = expression.match(/'[^']*'|[\w.-]+|==|!=|&&|\|\||[(),]/g) ?? [];
  if (tokens.join("") !== expression.replace(/'[^']*'|\s+/g, (m) => (m.startsWith("'") ? m : ""))) throw new Error(`Unsupported expression: ${expression}`);
  let at = 0;
  const number = (v: unknown) => (v === null || v === "" ? 0 : Number(v));
  const same = (a: unknown, b: unknown) => (typeof a === typeof b ? a === b : number(a) === number(b));
  const truthy = (v: unknown) => v !== null && v !== false && v !== "" && v !== 0;
  const primary = (): unknown => {
    const token = tokens[at++];
    if (token === "(") {
      const inner = or();
      if (tokens[at++] !== ")") throw new Error(`Unbalanced parentheses: ${expression}`);
      return inner;
    }
    if (token.startsWith("'")) return token.slice(1, -1);
    if (token === "true" || token === "false") return token === "true";
    if (tokens[at] !== "(") return token.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown> | null)?.[key] ?? null, context);
    if (token !== "format") throw new Error(`Unsupported function: ${token}`);
    const args: unknown[] = [];
    for (at++; tokens[at] !== ")";) {
      if (tokens[at] === ",") at++;
      else args.push(or());
    }
    at++;
    return String(args[0]).replace(/\{(\d+)\}/g, (_, n: string) => String(args[Number(n) + 1]));
  };
  const compare = (): unknown => {
    const left = primary();
    const op = tokens[at];
    if (op !== "==" && op !== "!=") return left;
    at++;
    return same(left, primary()) === (op === "==");
  };
  const and = (): unknown => {
    let value = compare();
    while (tokens[at] === "&&") {
      at++;
      const right = compare();
      if (truthy(value)) value = right;
    }
    return value;
  };
  function or(): unknown {
    let value = and();
    while (tokens[at] === "||") {
      at++;
      const right = and();
      if (!truthy(value)) value = right;
    }
    return value;
  }
  const value = or();
  if (at !== tokens.length) throw new Error(`Unsupported expression: ${expression}`);
  return value;
}

/** What GitHub hands the expressions of a deploy.yml run. A push has no inputs. */
const deployRun = (event: "push" | "workflow_dispatch", ref: string, verifyOnly?: boolean) => ({
  github: { event_name: event, ref },
  vars: { DEPLOY_ENABLED: "true" },
  inputs: event === "workflow_dispatch" ? { verify_only: verifyOnly ?? false } : {},
});
const MAIN = "refs/heads/main";

describe("runner selection", () => {
  const routing = {
    "browser-tests.yml": { playwright: "verify", report: "verify" },
    "deploy.yml": { tested: "verify", verify: "reusable", "check-artifact": "verify", deploy: "deploy" },
    "mutation.yml": { mutate: "verify", report: "verify" },
    "pull-request.yml": { changes: "verify", verify: "reusable", gate: "verify" },
    "test-review-models.yml": { list: "hosted", report: "verify" },
    "verify.yml": { check: "verify", "worker-tests": "verify", smoke: "verify", local: "verify" },
    // GitHub's runners in every mode (the headers of these two say why).
    "test-review.yml": { decide: "hosted", review: "hosted", finish: "hosted" },
    "test-review-label.yml": { asked: "hosted" },
  };

  it("covers every job, with hosted defaults and separate local verification and deploy labels", () => {
    expect(Object.keys(routing).sort()).toEqual(Object.keys(ALL_YML).sort());
    for (const [file, routes] of Object.entries(routing)) {
      const actual = jobs(ALL_YML[file]);
      expect(Object.keys(actual).sort(), file).toEqual(Object.keys(routes).sort());
      expect(Object.entries(routes)).not.toHaveLength(0);
      for (const [name, role] of Object.entries(routes)) {
        const job = actual[name];
        const on = job.lines.filter((line) => /^ {4}runs-on:/.test(line));
        if (role === "reusable") {
          expect(job.uses, name).toBe("./.github/workflows/verify.yml");
          expect(on, name).toEqual([]);
          continue;
        }
        expect(on, name).toHaveLength(1);
        if (role === "hosted") {
          expect(on[0], `${file}/${name}`).toBe("    runs-on: ubuntu-latest");
          continue;
        }
        // Read the actual lookup table and expression, including that the default applies only to the empty variable.
        // A workflow a pull request reaches puts the fork rule first (O.18); the others have no pull request to route.
        const parsed = /^ {4}runs-on: \$\{\{ fromJSON\('([^']+)'\)\[(\(.+\) && 'hosted' \|\| )?vars\.(\w+) \|\| '(\w+)'\] \}\}$/.exec(on[0]);
        expect(parsed, `${file}/${name} must select a validated runner mode`).not.toBeNull();
        if (!parsed) continue;
        const [, table, forkFirst, variable, fallback] = parsed;
        expect(forkFirst, `${file}/${name}`).toBe(PR_REACHED.includes(file) ? `${FORK_RULE} && 'hosted' || ` : undefined);
        expect(variable).toBe(role === "deploy" ? "DEPLOY_RUNNER_MODE" : "CI_RUNNER_MODE");
        expect(fallback).toBe("hosted");
        const labels = JSON.parse(table) as Record<string, string[]>;
        expect(labels).toEqual({ hosted: ["ubuntu-latest"], local: [`trip-ci-${role}`] });
        expect(Object.hasOwn(labels, "external")).toBe(false);
      }
    }
  });

  /** The runner a job's `runs-on` picks for a run, or null when the mode is not in its table (the run then fails). */
  const runnerOf = (job: Job, context: Record<string, unknown>) => {
    const [, table, index] = /^ {4}runs-on: \$\{\{ fromJSON\('([^']+)'\)\[(.+)\] \}\}$/.exec(job.lines.find((l) => /^ {4}runs-on:/.test(l)) ?? "") ?? [];
    return (JSON.parse(table) as Record<string, string[]>)[String(evaluate(index, context))]?.[0] ?? null;
  };
  const PR_JOBS: [string, Job][] = [...Object.entries(prJobs), ...Object.entries(verifyJobs)].filter(([, job]) => !job.uses);

  it("a fork's pull request runs on GitHub's runners, whatever CI_RUNNER_MODE says; an own branch's follows it (O.18)", () => {
    expect(PR_JOBS.map(([name]) => name).sort()).toEqual(["changes", "check", "gate", "local", "smoke", "worker-tests"]);
    for (const [name, job] of PR_JOBS) {
      for (const mode of ["local", "hosted", undefined]) {
        // A fork: another repository, a fork whose repository was deleted since (no head repository), or a name that
        // differs only by owner.
        for (const head of ["someone/trip-planner-app", null, "Owner/trip-planner-app-fork"]) {
          expect(runnerOf(job, prRun(mode, head)), `${name}, ${mode}, fork ${head}`).toBe("ubuntu-latest");
        }
        expect(runnerOf(job, prRun(mode, REPO)), `${name}, ${mode}, own branch`).toBe(mode === "local" ? "trip-ci-verify" : "ubuntu-latest");
      }
      // A push or a run by hand (Verify before a deploy) follows the variable alone.
      expect(runnerOf(job, { ...verifyRun("local"), github: { event_name: "push", repository: REPO } }), name).toBe("trip-ci-verify");
      expect(runnerOf(job, { ...verifyRun("hosted"), github: { event_name: "push", repository: REPO } }), name).toBe("ubuntu-latest");
    }
  });

  it("every condition that depends on the runner mode, in a workflow a pull request reaches, carries the same fork rule (O.18)", () => {
    for (const file of PR_REACHED) {
      const code = ALL_YML[file].split("\n").filter((l) => !/^\s*#/.test(l));
      // Every mention of the variable is inside one of the three expressions; nothing reads it bare.
      const uses = code.join("\n").match(/vars\.CI_RUNNER_MODE/g)?.length ?? 0;
      const covered = code.join("\n").split(LOCAL_MODE).length - 1 + code.join("\n").split(HOSTED_MODE).length - 1 + code.join("\n").split(`${FORK_RULE} && 'hosted' || vars.CI_RUNNER_MODE`).length - 1;
      expect(uses, file).toBeGreaterThan(0);
      expect(covered, `${file}: a condition reads CI_RUNNER_MODE without the fork rule; use the expressions in pull-request.yml's header`).toBe(uses);
    }
    // The two decide opposite things for every kind of run, so each step and job belongs to exactly one side.
    for (const mode of ["local", "hosted", undefined]) {
      for (const context of [prRun(mode, REPO), prRun(mode, "someone/fork"), prRun(mode, null), { ...verifyRun(mode), github: { event_name: "push", repository: REPO } }]) {
        expect(evaluate(LOCAL_MODE, context)).not.toBe(evaluate(HOSTED_MODE, context));
      }
    }
    expect(evaluate(LOCAL_MODE, prRun("local", REPO))).toBe(true);
    expect(evaluate(LOCAL_MODE, prRun("local", "someone/fork"))).toBe(false);
  });

  it("for a fork's pull request with CI_RUNNER_MODE local, the jobs and gate steps are those of GitHub's runners (O.18)", () => {
    const fork = prRun("local", "someone/fork");
    const own = prRun("local", REPO);
    const runs = (job: Job, context: Record<string, unknown>) => evaluate(job.if.replace(/^\$\{\{ (.+) \}\}$/, "$1"), context) === true;
    expect(runs(prJobs.changes, fork)).toBe(true);
    expect(runs(prJobs.changes, own)).toBe(false);
    for (const name of TESTED) expect(runs(verifyJobs[name], fork), name).toBe(true);
    expect(runs(verifyJobs[LOCAL], fork)).toBe(false);
    expect(runs(verifyJobs[LOCAL], own)).toBe(true);
    const gateStep = (marker: string) => prJobs.gate.steps.find((s) => s.includes(marker)) ?? "";
    const stepRuns = (step: string, context: Record<string, unknown>) => evaluate((/^ {6,8}(?:- )?if: (.+)$/m.exec(step)?.[1] ?? "true").replace("failure() && ", "").replace(" && steps.plan.outputs.checks == 'true'", ""), context) === true;
    expect(stepRuns(gateStep("CHANGES:"), fork)).toBe(true);
    expect(stepRuns(gateStep("uses: ./.github/actions/verify-local"), fork)).toBe(false);
    expect(stepRuns(gateStep("uses: ./.github/actions/verify-local"), own)).toBe(true);
  });

  it("no workflow uses pull_request_target, only the test review uses workflow_run, and only the workflows with the fork rule, and the review's label, start on a pull request (O.18, V.10)", () => {
    for (const [file, text] of Object.entries(ALL_YML)) {
      const code = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
      expect(code, file).not.toMatch(/pull_request_target/);
      expect(/workflow_run/.test(code), file).toBe(file === "test-review.yml");
      const on = text.split(/^on:$/m)[1]?.split(/^\S/m)[0] ?? "";
      expect(/^\s+pull_request:/m.test(on), file).toBe(file === "pull-request.yml" || file === "test-review-label.yml");
    }
    // verify.yml has no trigger of its own: a pull request reaches it through pull-request.yml.
    expect(verifyYml).toMatch(/^on:\n {2}workflow_call:$/m);
  });
});

describe("the release gate", () => {
  it("deploy can't run unless smoke passed", () => {
    expect(Object.keys(verifyJobs).sort()).toEqual([...TESTED, LOCAL].sort());
    expect(deployJobs.verify.uses).toBe("./.github/workflows/verify.yml");
    expect(prJobs.verify.uses).toBe("./.github/workflows/verify.yml");
    expect([...closure("deploy", deployJobs)].sort(), "deploy").toEqual([...TESTED, LOCAL].sort());
    // Verify itself carries no status function either: a failed or cancelled `tested` job stops the run, it never skips the tests.
    expect(deployJobs.verify.if).toBe("");
    expect(deployJobs.verify.needs).toEqual(["tested"]);
    for (const input of ["unit", "worker", "smoke"]) expect(scalars(verifyYml, "on", "workflow_call", "inputs", input)).toMatchObject({ type: "boolean", default: "true" });
    // A status function in `if` could make the job run despite a failed need.
    expect(j.deploy.if).not.toMatch(/always\(\)|failure\(\)|!cancelled\(\)/);
  });

  it("deploy stays off until the repository variable DEPLOY_ENABLED is \"true\", and only on main", () => {
    expect(j.deploy.if).toContain("github.ref == 'refs/heads/main'");
    expect(j.deploy.if).toContain("vars.DEPLOY_ENABLED == 'true'");
    // The condition reads a variable, never a secret: a job-level `if` cannot see one.
    expect(j.deploy.if).not.toContain("secrets.");
  });

  it("verify-only dispatch transfers the tested artifact without permitting the production job", () => {
    expect(scalars(deployYml, "on", "workflow_dispatch", "inputs", "verify_only")).toMatchObject({ type: "boolean", default: "false" });
    const artifact = deployJobs["check-artifact"];
    expect(artifact.needs).toEqual(["verify"]);
    const runs = (job: Job, ...run: Parameters<typeof deployRun>) => evaluate(job.if, deployRun(...run)) === true;
    expect(runs(j.deploy, "push", MAIN)).toBe(true);
    expect(runs(j.deploy, "workflow_dispatch", MAIN)).toBe(true);
    expect(runs(j.deploy, "workflow_dispatch", MAIN, true)).toBe(false);
    expect(runs(j.deploy, "workflow_dispatch", "refs/heads/trial", true)).toBe(false);
    expect(runs(artifact, "push", MAIN)).toBe(false);
    expect(runs(artifact, "workflow_dispatch", MAIN)).toBe(false);
    expect(runs(artifact, "workflow_dispatch", MAIN, true)).toBe(true);
    expect(runs(artifact, "workflow_dispatch", "refs/heads/trial", true)).toBe(true);
    expect(scalars(deployYml, "jobs", "check-artifact").permissions).toBe("{}");
    expect(artifact.lines.join("\n")).not.toMatch(/secrets\.|environment:|wrangler/);
    expect(artifact.steps.join("\n")).toMatch(/actions\/download-artifact@[a-f0-9]{40}/);
    expect(artifact.steps.join("\n")).toContain("name: app-dist");
    expect(artifact.steps.join("\n")).toContain("sha256sum --quiet -c dist.sha256");
  });

  it("a pull request runs the scope check, Verify for anything but docs, and the gate: no deploy, no secret", () => {
    expect(Object.keys(prJobs)).toEqual(["changes", "verify", "gate"]);
    expect(prYml).not.toMatch(/wrangler|secrets\.|environment:/);
  });
});

/**
 * H.5: the main ruleset requires one check, `PR gate`, so it must report on EVERY pull request, docs-only ones
 * included. A workflow-level path filter would mean no run, so no check, so a docs-only PR that can never merge.
 */
describe("the pull-request gate", () => {
  const gate = prJobs.gate;
  const hostedStep = gate.steps.find((s) => s.includes("CHANGES:")) ?? "";
  const planStep = gate.steps.find((s) => s.includes("id: plan")) ?? "";
  const runGate = (env: Record<string, string>) => spawnSync("bash", ["-c", script(hostedStep)], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" }).status;
  const scopeStep = scopeSteps.find((s) => s.includes("id: scope")) ?? "";
  const manifestStep = scopeSteps.find((s) => s.includes("mapfile")) ?? "";
  const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };

  it("a docs-only PR still produces the required gate check: no workflow-level path filter", () => {
    expect(prYml).not.toMatch(/paths-ignore|^\s+paths:/m);
    expect(prYml).toMatch(/^ {4}name: PR gate$/m);
  });

  it("taking a label off re-runs only the fix-or-feature check: no scope check, install, build or tests (O.12)", () => {
    // Not `labeled`: opening with a label sends it beside `opened`, a second run for every pull request (2026-12-29).
    expect(prYml).toMatch(/^ {4}types: \[opened, synchronize, reopened, unlabeled\]$/m);
    const stepRuns = (step: string, mode: string, action: string) => {
      const condition = /^ {6,8}(?:- )?if: (.+)$/m.exec(step)?.[1];
      if (condition === undefined) return true;
      // `failure()` is the failed-run upload and the plan's own output is only known at run time; true here.
      const plain = condition.replace("failure() && ", "").replace(" && steps.plan.outputs.checks == 'true'", "");
      return evaluate(plain, { ...verifyRun(mode), github: { event: { action } } }) === true;
    };
    const guardStep = gate.steps.find((s) => s.includes("name: Code run before this label change")) ?? "";
    const stepNames = gate.steps.map((s) => /- name: (The base branch's pr-kind\.ts|Label, title and AI used|The base branch's test-weakened\.ts|Tests weakened|Code run before this label change)$/m.exec(s)?.[1]).filter(Boolean);
    expect(stepNames).toEqual(["The base branch's pr-kind.ts", "Label, title and AI used", "The base branch's test-weakened.ts", "Tests weakened", "Code run before this label change"]);
    expect(guardStep).toContain("pr-kind.ts\" guard");
    // The guard reads other runs of this workflow, and is told which pull request is its own.
    expect(gate.lines.join("\n")).toMatch(/^ {6}actions: read$/m);
    expect(guardStep).toContain("PR_NUMBER: ${{ github.event.pull_request.number }}");
    for (const mode of ["local", "hosted"]) {
      for (const action of ["labeled", "unlabeled"]) {
        const ran = gate.steps.filter((s) => stepRuns(s, mode, action));
        // Only the checkout and Node it needs, and the check itself.
        expect(ran.some((s) => s.includes("name: Label, title and AI used")), `${mode} ${action}`).toBe(true);
        // (The trace upload is `failure()` only, and with `if-no-files-found: ignore` is a no-op after a failed label check.)
        for (const s of ran) expect(/- name: (The base branch's pr-kind\.ts|Label, title and AI used|The base branch's test-weakened\.ts|Tests weakened|Code run before this label change)$|actions\/checkout@|actions\/setup-node@|actions\/upload-artifact@/m.test(s), `${mode} ${action}: ${s}`).toBe(true);
        // The guard runs after the label check, so a label mistake is reported first, and only on label events.
        expect(ran.some((s) => s.includes("name: Code run before this label change")), `${mode} ${action}`).toBe(true);
        expect(stepRuns(guardStep, mode, "synchronize")).toBe(false);
      }
      // A push still runs everything it ran before.
      const pushSteps = gate.steps.filter((s) => stepRuns(s, mode, "synchronize"));
      const labelSteps = gate.steps.filter((s) => stepRuns(s, mode, "unlabeled") && s !== guardStep);
      expect(pushSteps.length).toBeGreaterThan(labelSteps.length);
    }
    expect(evaluate(prJobs.changes.if, { ...verifyRun("hosted"), github: { event: { action: "unlabeled" } } })).toBe(false);
    expect(evaluate(prJobs.changes.if, { ...verifyRun("hosted"), github: { event: { action: "synchronize" } } })).toBe(true);
  });

  it("label runs have a concurrency group of their own, so they never take a code run's place, and a push still cancels", () => {
    const concurrency = scalars(prYml, "concurrency");
    const expr = (text: string) => /^\$\{\{ (.+) \}\}$/.exec(text)?.[1] ?? "";
    const at = (action: string, number = 7) => ({ github: { event: { action, pull_request: { number } } } });
    const group = (action: string, number = 7) => evaluate(expr(concurrency.group), at(action, number));
    const cancels = (action: string) => evaluate(expr(concurrency["cancel-in-progress"]), at(action));
    for (const code of ["opened", "synchronize", "reopened"]) {
      expect(group(code)).toBe("pull-request-7");
      expect(cancels(code)).toBe(true);
      for (const label of ["labeled", "unlabeled"]) expect(group(label), `${label} vs ${code}`).not.toBe(group(code));
    }
    expect(group("labeled")).toBe("pull-request-7-labels");
    expect(group("unlabeled")).toBe(group("labeled"));
    expect(cancels("labeled")).toBe(false);
    expect(cancels("unlabeled")).toBe(false);
    // Another pull request's runs are in other groups.
    expect(group("synchronize", 8)).not.toBe(group("synchronize"));
    expect(group("labeled", 8)).not.toBe(group("labeled"));
  });

  describe("the label check and the guard run the base branch's pr-kind.ts, never the pull request's", () => {
    const baseStep = gate.steps.find((s) => s.includes("id: kind-script")) ?? "";
    const kindStep = gate.steps.find((s) => /- name: Label, title and AI used$/m.test(s)) ?? "";
    const guardStep = gate.steps.find((s) => s.includes("name: Code run before this label change")) ?? "";
    const BASE = "b".repeat(40);
    /** A step's real script with stub `gh`, `node` and `git`: gh answers from `answers`, node and git print what they were given. */
    function step(body: string, env: Record<string, string>, answers: { listing?: object[] | "error"; blob?: string | "error"; hash?: string } = {}) {
      const dir = mkdtempSync(join(tmpdir(), "pr-kind-base-"));
      try {
        mkdirSync(join(dir, "bin"));
        mkdirSync(join(dir, "temp"));
        if (answers.listing !== "error") writeFileSync(join(dir, "listing.json"), JSON.stringify(answers.listing ?? []));
        if (answers.blob !== "error") writeFileSync(join(dir, "blob"), answers.blob ?? "// base copy\n");
        // `gh api <path> --jq <filter>` applies the filter as gh does; the blob call has `-H` instead.
        writeFileSync(
          join(dir, "bin", "gh"),
          `#!/bin/sh\ncase "$2" in\n  */contents/app/scripts\\?ref=*) [ -f "${dir}/listing.json" ] || exit 1; jq -r "$4" "${dir}/listing.json";;\n  */git/blobs/*) [ -f "${dir}/blob" ] || exit 1; cat "${dir}/blob";;\n  *) exit 1;;\nesac\n`,
          { mode: 0o755 },
        );
        writeFileSync(join(dir, "bin", "node"), `#!/bin/sh\necho "node $*"\n`, { mode: 0o755 });
        writeFileSync(join(dir, "bin", "git"), `#!/bin/sh\necho "${answers.hash ?? ID}"\n`, { mode: 0o755 });
        const out = join(dir, "github-output");
        writeFileSync(out, "");
        const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script(body)], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, RUNNER_TEMP: join(dir, "temp"), GITHUB_OUTPUT: out, REPO: "o/r", GH_TOKEN: "x", ...env } });
        const fetched = existsSync(join(dir, "temp", "pr-kind.ts")) ? readFileSync(join(dir, "temp", "pr-kind.ts"), "utf8") : null;
        return { status: r.status, out: readFileSync(out, "utf8").trim(), stdout: r.stdout, fetched, temp: join(dir, "temp") };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const ID = "a".repeat(40);
    const listing = [{ type: "file", name: "pr-scope.ts", sha: "c".repeat(40) }, { type: "file", name: "pr-kind.ts", sha: ID }];

    it("fetches the base's copy by its git id and checks the bytes", () => {
      const r = step(baseStep, { BASE_SHA: BASE }, { listing });
      expect(r).toMatchObject({ status: 0, out: "base=true", fetched: "// base copy\n" });
      // The bytes are not what the id names: fail, never fall back to the pull request's copy.
      expect(step(baseStep, { BASE_SHA: BASE }, { listing, hash: "d".repeat(40) })).toMatchObject({ status: 1, out: "" });
    });

    it("says base=false only when the base's folder lists no pr-kind.ts, and fails when it cannot read", () => {
      expect(step(baseStep, { BASE_SHA: BASE }, { listing: listing.slice(0, 1) })).toMatchObject({ status: 0, out: "base=false", fetched: null });
      for (const answers of [{ listing: "error" as const }, { listing, blob: "error" as const }]) expect(step(baseStep, { BASE_SHA: BASE }, answers)).toMatchObject({ status: 1, out: "" });
      expect(step(baseStep, { BASE_SHA: "main" }, { listing })).toMatchObject({ status: 1, out: "" });
    });

    it("runs the base's copy; with none, skips the label check with a notice and guards with the pull request's own; no answer fails", () => {
      const kind = step(kindStep, { BASE_KIND: "true" });
      expect(kind.status).toBe(0);
      expect(kind.stdout.trim()).toBe(`node ${kind.temp}/pr-kind.ts`);
      const bootstrap = step(kindStep, { BASE_KIND: "false" });
      expect(bootstrap.status).toBe(0);
      expect(bootstrap.stdout).toContain("::notice title=Fix or feature::");
      expect(bootstrap.stdout).not.toContain("node ");
      for (const s of [kindStep, guardStep]) for (const answer of ["", "yes"]) expect(step(s, { BASE_KIND: answer }).status, `${answer}`).toBe(1);
      const guard = step(guardStep, { BASE_KIND: "true" });
      expect(guard.stdout.trim()).toBe(`node ${guard.temp}/pr-kind.ts guard`);
      expect(step(guardStep, { BASE_KIND: "false" }).stdout.trim()).toBe("node app/scripts/pr-kind.ts guard");
      // The pull request's own copy is never the label check, and the base step's answer is what both read.
      expect(script(kindStep)).not.toMatch(/node\s+"?app\/scripts\/pr-kind\.ts/);
      for (const s of [kindStep, guardStep]) expect(s).toContain("BASE_KIND: ${{ steps.kind-script.outputs.base }}");
      expect(gate.steps.indexOf(baseStep)).toBeLessThan(gate.steps.indexOf(kindStep));
      expect(baseStep).toContain("BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    });
  });

  it("the gate runs whatever happened before it, can still be cancelled, and on GitHub's runners waits for the scope check and Verify", () => {
    // `always()` would also report, but such a job cannot be cancelled: a newer push could not stop the local runner's
    // ten minutes of checks for the commit it replaced (seen on 2026-11-30).
    expect(gate.if).toBe("${{ !cancelled() }}");
    expect([...gate.needs].sort()).toEqual(["changes", "verify"]);
    expect(prJobs.verify.if).toBe("needs.changes.outputs.code == 'true' || needs.changes.outputs.claude == 'true' || needs.changes.outputs.e2e == 'true'");
    expect(prJobs.verify.needs).toEqual(["changes"]);
  });

  it("each step of the gate belongs to one runner mode: reading results on GitHub's runners, doing the work on the local one", () => {
    const runsIn = (step: string, mode: string | undefined) => {
      const condition = /^ {6,8}(?:- )?if: (.+)$/m.exec(step)?.[1] ?? "";
      if (condition === "") return true; // no condition: every mode
      // `failure()` and the plan's own output are true here: the question is only which mode the step is for.
      return evaluate(condition.replace("failure() && ", "").replace(" && steps.plan.outputs.checks == 'true'", ""), verifyRun(mode)) === true;
    };
    // The fix-or-feature check (O.12) runs in both modes, with its own checkout and Node on GitHub's runners.
    const kindStep = (s: string) => s.includes("name: Label, title and AI used") || s.includes("id: kind-script") || s.includes("name: Tests weakened") || s.includes("id: weakened-script");
    const kindHosted = (s: string) => (s.includes("actions/checkout@") && !s.includes("fetch-depth")) || s.includes("actions/setup-node@");
    expect(gate.steps).not.toHaveLength(0);
    for (const step of gate.steps) {
      if (step.includes("name: Code run before this label change")) {
        // Label events only, in either mode (the next test).
        for (const mode of ["local", undefined, "hosted"]) expect(runsIn(step, mode), step).toBe(false);
      } else if (kindStep(step) || step.includes("name: Docs drift") || step.includes("name: Dependency audit") || step.includes("name: Dependency review")) {
        for (const mode of ["local", undefined, "hosted"]) expect(runsIn(step, mode), step).toBe(true);
      } else if (kindHosted(step)) {
        expect(runsIn(step, "local"), step).toBe(false);
        for (const mode of [undefined, "hosted"]) expect(runsIn(step, mode), step).toBe(true);
      } else {
        expect(runsIn(step, "local"), step).toBe(step !== hostedStep);
        for (const mode of [undefined, "hosted"]) expect(runsIn(step, mode), step).toBe(step === hostedStep);
      }
    }
    // On GitHub's runners the gate holds no checkout: it only reads the other jobs' results.
    expect(hostedStep).not.toContain("uses:");
    // On the local runner the other two jobs stand down, so nothing but the gate takes a turn on the Mac.
    for (const mode of [undefined, "hosted"]) expect(evaluate(prJobs.changes.if, verifyRun(mode))).toBe(true);
    expect(evaluate(prJobs.changes.if, verifyRun("local"))).toBe(false);
    const order = ["actions/checkout@", "./.github/actions/pr-scope", "id: plan", "./.github/actions/verify-local"].map((mark) => gate.steps.findIndex((s) => s.includes(mark)));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(gate.steps[order[3]]).toContain("steps.plan.outputs.checks == 'true'");
    expect(gate.steps[order[3]]).toContain("worker: ${{ steps.plan.outputs.worker }}");
    expect(gate.steps[order[3]]).toContain("smoke: ${{ steps.plan.outputs.smoke }}");
  });

  it("the ruleset file requires exactly the gate's check name and the test review's status (V.10)", () => {
    const rs = JSON.parse(readFileSync(join(root, "..", ".github", "settings", "main-ruleset.json"), "utf8"));
    const required = rs.rules.find((r: { type: string }) => r.type === "required_status_checks").parameters.required_status_checks;
    expect(required.map((c: { context: string }) => c.context)).toEqual(["PR gate", REVIEW_STATUS]);
  });

  it("both runner modes work out the scope with the same action, from the pull request's base and head", () => {
    for (const job of [prJobs.changes, gate]) {
      const step = job.steps.find((s) => s.includes("./.github/actions/pr-scope")) ?? "";
      expect(step).toContain("base: ${{ github.event.pull_request.base.sha }}");
      expect(step).toContain("head: ${{ github.event.pull_request.head.sha }}");
    }
  });

  /**
   * What the scope step prints for a pull request, in a throwaway repo: a base commit holding `baseScript` as
   * app/scripts/pr-scope.ts (none when null), then a head commit that writes `headFiles`.
   */
  function scopeStepOn(baseScript: string | null, headFiles: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "pr-scope-"));
    const tmp = mkdtempSync(join(tmpdir(), "runner-temp-"));
    try {
      const sh = (cmd: string) => {
        const r = spawnSync("bash", ["-c", cmd], { cwd: dir, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const write = (file: string, text: string) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), text);
      };
      sh("git init -q");
      write("README.md", "one\n");
      if (baseScript !== null) write("app/scripts/pr-scope.ts", baseScript);
      sh("git add -A && git commit -qm base");
      const base = sh("git rev-parse HEAD");
      for (const [file, text] of Object.entries(headFiles)) write(file, text);
      sh("git add -A && git commit -qm head");
      const head = sh("git rev-parse HEAD");
      const out = join(dir, "github-output");
      writeFileSync(out, "");
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", script(scopeStep)], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: out, RUNNER_TEMP: tmp } });
      if (r.status !== 0) throw new Error(`scope step failed: ${r.stderr}`);
      return readFileSync(out, "utf8").trim();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const realScript = readFileSync(join(root, "scripts/pr-scope.ts"), "utf8");
  /** A head commit that changes app code AND rewrites pr-scope.ts to say docs-only. */
  const hostile = { "app/scripts/pr-scope.ts": 'console.log("code=false");\n', "app/code.ts": "export const x = 1;\n" };

  it("the scope step runs the BASE branch's pr-scope.ts, so a PR that rewrites it to print code=false still gets Verify", () => {
    expect(scopeStepOn(realScript, hostile)).toContain("code=true");
    expect(script(scopeStep)).toContain('git show "$BASE_SHA:app/scripts/pr-scope.ts"');
  });

  it("the scope step fails closed (everything true) when the base has no pr-scope.ts", () => {
    expect(scopeStepOn(null, hostile).split("\n").sort()).toEqual(["claude=true", "code=true", "e2e=true", "worker=true"]);
  });

  it("the manifest check runs the base's evidence.ts when the base has one", () => {
    expect(script(manifestStep)).toContain('git show "$BASE_SHA:app/scripts/evidence.ts"');
  });

  /**
   * T.18: the checkouts leave out old file contents, so the base's copy of a script the pull request changed is not
   * there, and with the token dropped git cannot get it. Here: a clone made that way of a base holding both scripts
   * and a head that rewrites pr-scope.ts, its remote then pointed nowhere, and a stub `gh` that answers a blob
   * request as `answer` says. Returns the first step's result and what `git show` then gives for the base's pr-scope.ts.
   */
  const baseStep = scopeSteps.find((s) => s.includes("id: base-scripts")) ?? "";
  function baseScriptsStepOn(answer: "right" | "wrong" | "error", base: "has both" | "has neither" | "unknown commit" = "has both") {
    const dir = mkdtempSync(join(tmpdir(), "base-scripts-"));
    try {
      const sh = (cmd: string, cwd = dir) => {
        const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const origin = join(dir, "origin");
      const clone = join(dir, "clone");
      mkdirSync(join(origin, "app", "scripts"), { recursive: true });
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "temp"));
      sh("git init -q -b main && git config uploadpack.allowFilter true", origin);
      writeFileSync(join(origin, "README.md"), "one\n");
      if (base !== "has neither") {
        writeFileSync(join(origin, "app/scripts/pr-scope.ts"), "// the base's scope script\n");
        writeFileSync(join(origin, "app/scripts/evidence.ts"), "// the base's evidence script\n");
      }
      sh("git add -A && git commit -qm base", origin);
      const baseSha = base === "unknown commit" ? "0".repeat(39) + "1" : sh("git rev-parse HEAD", origin);
      writeFileSync(join(origin, "app/scripts/pr-scope.ts"), "// the pull request's scope script\n");
      sh("git add -A && git commit -qm head", origin);
      sh(`git clone -q --filter=blob:none "file://${origin}" clone && git -C clone remote set-url origin "file://${join(dir, "gone")}"`);
      const asked = join(dir, "asked");
      const reply = { right: `git -C "${origin}" cat-file blob "$id"`, wrong: "echo something else", error: "exit 1" }[answer];
      writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash\necho "$@" >> "${asked}"\nid=$(sed -n 's|.*git/blobs/\\([0-9a-f]*\\).*|\\1|p' <<< "$*")\n${reply}\n`);
      chmodSync(join(dir, "bin", "gh"), 0o755);
      const env = { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, BASE_SHA: baseSha, RUNNER_TEMP: join(dir, "temp"), GITHUB_REPOSITORY: "someone/repo", GH_TOKEN: "t", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", script(baseStep)], { cwd: clone, encoding: "utf8", env });
      const shown = spawnSync("git", ["show", `${baseSha}:app/scripts/pr-scope.ts`], { cwd: clone, encoding: "utf8", env });
      return { status: r.status, out: r.stdout, asked: existsSync(asked) ? readFileSync(asked, "utf8").trim().split("\n") : [], shown: shown.status === 0 ? shown.stdout : null };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("a script the pull request changed is fetched from the API by its git id, and the base's copy can then be read (T.18)", () => {
    const r = baseScriptsStepOn("right");
    expect(r.out).toContain("The base's app/scripts/pr-scope.ts was fetched");
    expect(r.out).toContain("The base's app/scripts/evidence.ts is in the checkout.");
    expect(r.status).toBe(0);
    expect(r.asked).toHaveLength(1);
    expect(r.asked[0]).toMatch(/^api repos\/someone\/repo\/git\/blobs\/[0-9a-f]{40} /);
    expect(r.shown).toBe("// the base's scope script\n");
  });

  it("the job fails when a script the base has cannot be fetched or arrives as other bytes: never read as \"the base has none\" (T.18)", () => {
    for (const answer of ["error", "wrong"] as const) {
      const r = baseScriptsStepOn(answer);
      expect(r.status, answer).toBe(1);
      expect(r.out, answer).toMatch(answer === "error" ? /could not be fetched/ : /asked for [0-9a-f]{40} and received [0-9a-f]{40}/);
      expect(r.shown, answer).toBeNull();
    }
    expect(baseScriptsStepOn("error", "unknown commit")).toMatchObject({ status: 1, asked: [] });
  });

  it("a base with neither script asks the API for nothing, and the steps after it fail closed as before (T.18)", () => {
    expect(baseScriptsStepOn("error", "has neither")).toMatchObject({ status: 0, asked: [], shown: null });
  });

  it("the token is in the fetching step alone, which runs no script; the steps that run the scripts hold none (T.18)", () => {
    expect(baseStep).toContain("GH_TOKEN: ${{ inputs.token }}");
    expect(script(baseStep)).not.toMatch(/\bnode\b|\bnpm\b|\bnpx\b/);
    expect(scopeSteps.filter((s) => s !== baseStep)).not.toHaveLength(0);
    for (const step of scopeSteps.filter((s) => s !== baseStep)) expect(step).not.toMatch(/inputs\.token|GH_TOKEN|github\.token/);
    expect(scopeSteps.indexOf(baseStep)).toBe(0);
    for (const job of [prJobs.changes, gate]) expect(job.steps.find((s) => s.includes("./.github/actions/pr-scope"))).toContain("token: ${{ github.token }}");
  });

  it("the manifest check runs the BASE's evidence.ts when the pull request rewrote it and the checkout left the base's out (T.18)", () => {
    const dir = mkdtempSync(join(tmpdir(), "base-checker-"));
    try {
      const sh = (cmd: string, cwd = dir) => {
        const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const origin = join(dir, "origin");
      const clone = join(dir, "clone");
      for (const d of [join(origin, "app", "scripts"), join(origin, "docs", "evidence", "manifests"), join(dir, "bin"), join(dir, "temp")]) mkdirSync(d, { recursive: true });
      sh("git init -q -b main && git config uploadpack.allowFilter true", origin);
      writeFileSync(join(origin, "app/scripts/evidence.ts"), 'console.log("the base\'s checker refuses");\nprocess.exit(3);\n');
      sh("git add -A && git commit -qm base", origin);
      const base = sh("git rev-parse HEAD", origin);
      // A pull request that swaps the checker for one that passes everything, and adds a manifest.
      writeFileSync(join(origin, "app/scripts/evidence.ts"), 'console.log("the pull request\'s checker passes");\n');
      writeFileSync(join(origin, "docs/evidence/manifests/forged.json"), "{}\n");
      sh("git add -A && git commit -qm head", origin);
      const head = sh("git rev-parse HEAD", origin);
      sh(`git clone -q --filter=blob:none "file://${origin}" clone && git -C clone remote set-url origin "file://${join(dir, "gone")}"`);
      writeFileSync(join(dir, "bin", "gh"), `#!/bin/bash\nid=$(sed -n 's|.*git/blobs/\\([0-9a-f]*\\).*|\\1|p' <<< "$*")\ngit -C "${origin}" cat-file blob "$id"\n`);
      chmodSync(join(dir, "bin", "gh"), 0o755);
      const env = { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, BASE_SHA: base, HEAD_SHA: head, RUNNER_TEMP: join(dir, "temp"), GITHUB_REPOSITORY: "someone/repo", GH_TOKEN: "t", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
      // The Mac's own bash (3.2) has no `mapfile`; the runners' has. Where it is missing, a stand-in that fills the same array.
      const shim = 'type mapfile >/dev/null 2>&1 || mapfile() { manifests=(); local l; while IFS= read -r l; do manifests+=("$l"); done; }\n';
      const run = (step: string) => spawnSync("bash", ["-eo", "pipefail", "-c", shim + script(step)], { cwd: clone, encoding: "utf8", env });
      expect(run(baseStep).status).toBe(0);
      const checked = run(manifestStep);
      expect(checked.stdout, checked.stderr).toContain("the base's checker refuses");
      expect(checked.stdout).not.toContain("the pull request's checker");
      expect(checked.status).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Every checkout step in every workflow: its file and line, and the lines of its `with:` block without comments. */
  function checkouts(): { where: string; settings: string[]; patterns: string[] }[] {
    const out: { where: string; settings: string[]; patterns: string[] }[] = [];
    for (const [file, text] of Object.entries(ALL_YML)) {
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!/uses: actions\/checkout@/.test(line)) return;
        const withAt = lines.findIndex((l, n) => n > i && /^\s+with:$/.test(l));
        const indent = lines[withAt].search(/\S/);
        const rest = lines.slice(withAt + 1);
        const end = rest.findIndex((l) => l.trim() !== "" && l.search(/\S/) <= indent);
        const block = (end < 0 ? rest : rest.slice(0, end)).map((l) => l.replace(/ #.*$/, ""));
        const sparseAt = block.findIndex((l) => l.trim() === "sparse-checkout: |");
        const keyIndent = block[0].search(/\S/);
        const after = sparseAt < 0 ? [] : block.slice(sparseAt + 1);
        const stop = after.findIndex((l) => l.trim() !== "" && l.search(/\S/) <= keyIndent);
        const patterns = (stop < 0 ? after : after.slice(0, stop)).map((l) => l.trim()).filter(Boolean);
        out.push({ where: `${file} line ${i + 1}`, settings: block.filter((l) => l.search(/\S/) === keyIndent).map((l) => l.trim()), patterns });
      });
    }
    return out;
  }
  const PATTERNS = ["/*", "!/docs/evidence/**/*.webp", "!/docs/evidence/**/*.png"];

  it("every checkout leaves out the evidence screenshots and old file contents, and still drops its token (T.18)", () => {
    const all = checkouts();
    expect(all.length).toBeGreaterThanOrEqual(10);
    for (const c of all) {
      const hint = `${c.where}: copy the checkout's \`with:\` block from another checkout in this file (roadmap T.18)`;
      for (const setting of ["persist-credentials: false", "filter: blob:none", "sparse-checkout-cone-mode: false", "sparse-checkout: |"]) expect(c.settings, hint).toContain(setting);
      // Exactly these, in this order: a later line could bring the screenshots back.
      expect(c.patterns, hint).toEqual(PATTERNS);
    }
  });

  it("a checkout made with those patterns holds the manifests, the notes and the app's own images, and no evidence screenshot (T.18)", () => {
    const dir = mkdtempSync(join(tmpdir(), "sparse-"));
    try {
      const sh = (cmd: string, cwd = dir) => {
        const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } });
        if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
        return r.stdout.trim();
      };
      const origin = join(dir, "origin");
      const kept = ["docs/evidence/manifests/one.json", "docs/evidence/T.1/README.md", "app/public/icon.png", "app/src/a.webp", "README.md"];
      const left = ["docs/evidence/T.1/shot.png", "docs/evidence/T.1/deep/er/shot.webp", "docs/evidence/top.png"];
      for (const f of [...kept, ...left]) {
        mkdirSync(dirname(join(origin, f)), { recursive: true });
        writeFileSync(join(origin, f), `${f}\n`);
      }
      sh("git init -q -b main && git config uploadpack.allowFilter true && git add -A && git commit -qm one", origin);
      writeFileSync(join(dir, "patterns"), `${checkouts()[0].patterns.join("\n")}\n`);
      sh(`git clone -q --filter=blob:none --no-checkout "file://${origin}" clone`);
      const clone = join(dir, "clone");
      sh(`git sparse-checkout set --no-cone --stdin < "${join(dir, "patterns")}" && git checkout -q main && git remote set-url origin "file://${join(dir, "gone")}"`, clone);
      for (const f of kept) expect(existsSync(join(clone, f)), f).toBe(true);
      for (const f of left) {
        expect(existsSync(join(clone, f)), f).toBe(false);
        // Not fetched either, which is where the time went.
        expect(spawnSync("git", ["cat-file", "-e", `HEAD:${f}`], { cwd: clone, env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" } }).status, f).not.toBe(0);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Files a PR changes on top of a base that has the real pr-scope.ts: what the scope step prints for them. */
  const scopeOf = (files: string[]): Record<string, string> =>
    Object.fromEntries(scopeStepOn(realScript, Object.fromEntries(files.map((f) => [f, `${f}\n`]))).split("\n").map((l) => l.split("=")));

  /** What each kind of pull request gets. `worker` is whether its code reaches past the client-only folders. */
  it.each([
    ["a skills-only PR gets the unit checks, not the build", [".claude/skills/next-task/SKILL.md"], { code: "false", claude: "true", e2e: "false", worker: "false" }],
    ["a hooks-only PR gets the unit checks, not the build", [".claude/hooks/stop-check.sh", ".claude/settings.json"], { code: "false", claude: "true", e2e: "false", worker: "false" }],
    ["a docs-only PR gets no Verify (the gate's docs-drift step still runs)", ["docs/roadmap.md", "CLAUDE.md"], { code: "false", claude: "false", e2e: "false", worker: "false" }],
    ["an e2e-only PR gets the unit checks, not the build", ["app/e2e/family.spec.ts"], { code: "false", claude: "false", e2e: "true", worker: "false" }],
    ["skills and e2e together get the unit checks", [".claude/skills/x/SKILL.md", "app/e2e/a.spec.ts", "docs/a.md"], { code: "false", claude: "true", e2e: "true", worker: "false" }],
    ["a skill change with client-side code gets Verify without the Worker tests", [".claude/skills/x/SKILL.md", "app/src/main.tsx"], { code: "true", claude: "true", e2e: "false", worker: "false" }],
    ["Worker code gets all of Verify", ["app/worker/index.ts", "app/src/pages/Home.tsx"], { code: "true", claude: "false", e2e: "false", worker: "true" }],
    ["an e2e change with the Playwright config is code", ["app/e2e/a.spec.ts", "app/playwright.config.ts"], { code: "true", claude: "false", e2e: "true", worker: "true" }],
  ])("the scope step: %s", (_what, files, expected) => {
    expect(scopeOf(files)).toEqual(expected);
  });

  const drift = gate.steps.find((s) => /- name: Docs drift$/m.test(s)) ?? "";
  /**
   * The docs-drift step's script, run with stub `node` and `npm`: it installs only when nothing is installed yet (on the
   * local runner a pull request with code has Verify's install), and fails when the check does.
   */
  const runDrift = (installed: boolean, driftExit = 0) => {
    const dir = mkdtempSync(join(tmpdir(), "pr-drift-"));
    try {
      mkdirSync(join(dir, "bin"));
      if (installed) mkdirSync(join(dir, "node_modules"));
      for (const tool of ["node", "npm"]) writeFileSync(join(dir, "bin", tool), `#!/bin/sh\necho "${tool} $*" >> "${dir}/calls"\n[ "$1 $2" != "run docs-drift" ] || exit ${driftExit}\n`, { mode: 0o755 });
      const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script(drift)], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` } });
      return { status: r.status, calls: existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [] };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("a docs-only PR still runs the docs-drift check, in the gate, in both runner modes, from the fork and the own branch alike (O.20)", () => {
    expect(runDrift(false)).toEqual({ status: 0, calls: ["node scripts/ci-install.ts", "npm run docs-drift"] });
    expect(runDrift(true)).toEqual({ status: 0, calls: ["npm run docs-drift"] });
    expect(runDrift(true, 1).status).toBe(1);
    expect(drift).toMatch(/^ {8}working-directory: app$/m);
    expect(scripts["docs-drift"]).toBe("tsx scripts/docs-drift.ts");
    // The gate always runs (a docs-only PR skips Verify, never the gate), and the step's condition reads no scope.
    expect(drift).not.toMatch(/needs\.|steps\.|CI_RUNNER_MODE/);
    const condition = /^ {8}if: (.+)$/m.exec(drift)?.[1] ?? "";
    for (const run of [prRun("local", REPO), prRun("hosted", REPO), prRun("local", "someone/fork"), prRun(undefined, null)]) expect(evaluate(condition, run)).toBe(true);
    for (const action of ["labeled", "unlabeled"]) expect(evaluate(condition, { github: { event: { action } } })).toBe(false);
    // After the local runner's checks, so it can reuse their install.
    expect(gate.steps.indexOf(drift)).toBeGreaterThan(gate.steps.findIndex((s) => s.includes("uses: ./.github/actions/verify-local")));
    expect(gate.steps.indexOf(drift)).toBeGreaterThan(gate.steps.indexOf(hostedStep));
    // No token reaches the pull request's own script.
    expect(drift).not.toMatch(/GH_TOKEN|github\.token|secrets\./);
  });

  describe("dependencies are watched (A.4, audit CI-01)", () => {
    const stepNamed = (name: string) => gate.steps.find((s) => new RegExp(`- name: ${name}$`, "m").test(s)) ?? "";
    const audit = stepNamed("Dependency audit");
    const review = stepNamed("Dependency review");
    const dependabot = readFileSync(join(root, "..", ".github", "dependabot.yml"), "utf8");
    const blocks = dependabot.split(/^ {2}- package-ecosystem: /m).slice(1);

    it("the gate runs `npm audit` for what ships, from app/, on every pull request in both runner modes, never on a label change, with no token", () => {
      expect(/^ {8}run: (.+)$/m.exec(audit)?.[1]).toBe("npm audit --omit=dev --audit-level=high");
      expect(audit).toMatch(/^ {8}working-directory: app$/m);
      expect(audit).not.toMatch(/GH_TOKEN|github\.token|secrets\.|needs\.|steps\./);
      const condition = /^ {8}if: (.+)$/m.exec(audit)?.[1] ?? "";
      for (const run of [prRun("local", REPO), prRun("hosted", REPO), prRun("local", "someone/fork"), prRun(undefined, null)]) expect(evaluate(condition, run)).toBe(true);
      for (const action of ["labeled", "unlabeled"]) expect(evaluate(condition, { github: { event: { action } } })).toBe(false);
      // `npm run audit` is the test-quality audit, not this.
      expect(scripts.audit).toBe("tsx scripts/test-audit.ts");
    });

    it("dependency review is pinned, reads with the job's own read-only token, and is skipped while the repository is private", () => {
      expect(review).toMatch(/uses: actions\/dependency-review-action@[0-9a-f]{40} # v\d+\.\d+\.\d+$/m);
      const condition = /^ {8}if: (.+)$/m.exec(review)?.[1] ?? "";
      const event = (isPrivate: boolean | null, action = "synchronize") => ({ github: { event: { action, repository: isPrivate === null ? {} : { private: isPrivate } } } });
      expect(evaluate(condition, event(true))).toBe(false);
      expect(evaluate(condition, event(false))).toBe(true);
      expect(evaluate(condition, event(false, "labeled"))).toBe(false);
      expect(review).not.toMatch(/secrets\./);
      // The gate job has its own permissions block, which replaces the workflow-level one: check what the job really gets.
      expect(prYml.split(/^jobs:$/m)[0]).not.toMatch(/: write/);
      const permissions = scalars(prYml, "jobs", "gate", "permissions");
      expect(Object.keys(permissions).length).toBeGreaterThan(0);
      expect(Object.values(permissions).every((v) => v === "read")).toBe(true);
      expect(review).toMatch(/^ {10}fail-on-severity: high$/m);
      expect(review).toContain("comment-summary-in-pr: never");
    });

    it("Dependabot opens pull requests only for security advisories in app/'s npm packages, labelled `fix`, and leaves Playwright to the smoke image (decided 2026-12-21)", () => {
      // One ecosystem: workflow actions stay refreshed by hand (decided 2026-12-04), so no actions entry.
      expect(blocks.map((b) => b.split("\n")[0])).toEqual(["npm"]);
      expect(dependabot).toMatch(/^version: 2$/m);
      expect(dependabot).not.toMatch(/package-ecosystem: github-actions/);
      const [npm] = blocks;
      expect(npm).toMatch(/^ {4}directory: \/app$/m);
      // Zero open version-update pull requests: routine updates would each run the pipeline on the shared Mac.
      expect(npm).toMatch(/^ {4}open-pull-requests-limit: 0$/m);
      const labels = JSON.parse(readFileSync(join(root, "..", ".github", "settings", "labels.json"), "utf8")) as { name: string }[];
      // Exactly one of the two kinds, and one that the label file creates: the PR gate wants exactly one.
      const label = /^ {4}labels: \[(\w+)\]$/m.exec(npm)?.[1];
      expect(label).toBe("fix");
      expect(labels.map((l) => l.name)).toContain(label);
      // The smoke image's tag must equal the installed Playwright ("the smoke job's Playwright image" test), so a security
      // pull request for it alone would only fail that test.
      const ignored = [...npm.matchAll(/^ {6}- dependency-name: "?([^"\n]+)"?$/gm)].map((m) => m[1]);
      expect(ignored).toContain("@playwright/test");
    });
  });

  it("the scope step fails closed when the base's pr-scope.ts prints the old format (code only)", () => {
    // The base copy is simulated by a script that knows only `code=`: everything must run.
    const out = scopeStepOn('console.log("code=false");\n', { "docs/a.md": "x\n" });
    expect(out.split("\n").sort()).toEqual(["claude=true", "code=true", "e2e=true", "worker=true"]);
  });

  it.each([
    ["code", "code=true\\nclaude=false\\ne2e=false", "worker=true"],
    ["no code", "code=false\\nclaude=true\\ne2e=false", "worker=false"],
  ])("a base whose pr-scope.ts has no worker= line yet: the Worker tests run whenever code changed (%s)", (_what, printed, expected) => {
    const out = scopeStepOn(`console.log("${printed}");\n`, { "app/src/pages/Home.tsx": "x\n" }).split("\n");
    expect(out.filter((l) => l.startsWith("worker="))).toEqual([expected]);
  });

  /** What Verify is asked for on GitHub's runners, from the `changes` job's outputs. */
  const hostedPlan = (outputs: Record<string, string>) => {
    const context = { needs: { changes: { outputs } } };
    const input = (name: string) => evaluate(new RegExp(`^ {6}${name}: \\$\\{\\{ (.+) \\}\\}$`, "m").exec(prJobs.verify.lines.join("\n"))?.[1] ?? "", context) === true;
    const checks = evaluate(prJobs.verify.if, context) === true;
    return { checks, worker: checks && input("worker"), smoke: checks && input("smoke") };
  };
  /** The same decision on the local runner: the gate's own plan step, run for real. */
  const localPlan = (outputs: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "pr-plan-"));
    try {
      const out = join(dir, "github-output");
      writeFileSync(out, "");
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", script(planStep)], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: out, CODE: outputs.code ?? "", CLAUDE: outputs.claude ?? "", E2E: outputs.e2e ?? "", WORKER: outputs.worker ?? "" } });
      if (r.status !== 0) return null;
      return Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => [l.split("=")[0], l.split("=")[1] === "true"]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.each([
    ["docs only: Verify runs no checks, no Worker suite and no smoke (the gate's docs-drift step is not part of this plan)", { code: "false", claude: "false", e2e: "false", worker: "false" }, { checks: false, worker: false, smoke: false }],
    ["skills only: the unit checks", { code: "false", claude: "true", e2e: "false", worker: "false" }, { checks: true, worker: false, smoke: false }],
    ["browser tests only: the unit checks", { code: "false", claude: "false", e2e: "true", worker: "false" }, { checks: true, worker: false, smoke: false }],
    ["client-side code: the unit checks, the build and smoke", { code: "true", claude: "false", e2e: "false", worker: "false" }, { checks: true, worker: false, smoke: true }],
    ["other code: everything", { code: "true", claude: "false", e2e: "false", worker: "true" }, { checks: true, worker: true, smoke: true }],
    ["code and skills: everything", { code: "true", claude: "true", e2e: "true", worker: "true" }, { checks: true, worker: true, smoke: true }],
  ])("both runner modes run the same checks for a pull request: %s", (_what, outputs, expected) => {
    expect(hostedPlan(outputs)).toEqual(expected);
    expect(localPlan(outputs)).toEqual(expected);
  });

  it("the local plan fails on a scope that is not plainly true or false", () => {
    expect(localPlan({ code: "true", claude: "false", e2e: "false", worker: "" })).toBeNull();
    expect(localPlan({ code: "", claude: "", e2e: "", worker: "" })).toBeNull();
  });

  it("a pull request with no code runs the types, lint and unit tests, and no Worker suite or smoke", () => {
    // On GitHub's runners that is Verify's check job alone; on the local runner, the first step after the install.
    for (const cmds of [commands(verifyJobs.check), localSteps.filter((s) => !/if: inputs\.(worker|smoke)/.test(s)).map((s) => commands({ steps: [s] } as Job)).join("\n")]) {
      expect(cmds).toMatch(/\btsc -b\b/);
      expect(cmds).toMatch(/\bbiome lint\b/);
      expect(cmds).toMatch(/vitest run --project unit/);
      expect(cmds).not.toMatch(/--project (worker|trip-db)|vite build|playwright (test|install)/);
    }
  });

  it.each([
    ["scope check failed", { CHANGES: "failure", VERIFY: "skipped", CODE: "", CLAUDE: "", E2E: "" }, 1],
    ["scope check cancelled", { CHANGES: "cancelled", VERIFY: "skipped", CODE: "", CLAUDE: "", E2E: "" }, 1],
    ["docs-only: the results step passes with Verify skipped (docs drift is a step of its own, below)", { CHANGES: "success", VERIFY: "skipped", CODE: "false", CLAUDE: "false", E2E: "false" }, 0],
    ["docs-only, yet Verify ran", { CHANGES: "success", VERIFY: "success", CODE: "false", CLAUDE: "false", E2E: "false" }, 1],
    ["code changed and Verify passed", { CHANGES: "success", VERIFY: "success", CODE: "true", CLAUDE: "false", E2E: "false" }, 0],
    ["code changed and Verify failed", { CHANGES: "success", VERIFY: "failure", CODE: "true", CLAUDE: "false", E2E: "false" }, 1],
    ["code changed but Verify skipped", { CHANGES: "success", VERIFY: "skipped", CODE: "true", CLAUDE: "false", E2E: "false" }, 1],
    ["code changed and Verify cancelled", { CHANGES: "success", VERIFY: "cancelled", CODE: "true", CLAUDE: "false", E2E: "false" }, 1],
    ["skills-only: Verify passed", { CHANGES: "success", VERIFY: "success", CODE: "false", CLAUDE: "true", E2E: "false" }, 0],
    ["skills-only: Verify failed", { CHANGES: "success", VERIFY: "failure", CODE: "false", CLAUDE: "true", E2E: "false" }, 1],
    ["skills-only: Verify skipped", { CHANGES: "success", VERIFY: "skipped", CODE: "false", CLAUDE: "true", E2E: "false" }, 1],
    ["e2e-only: Verify passed", { CHANGES: "success", VERIFY: "success", CODE: "false", CLAUDE: "false", E2E: "true" }, 0],
    ["e2e-only: Verify failed", { CHANGES: "success", VERIFY: "failure", CODE: "false", CLAUDE: "false", E2E: "true" }, 1],
    ["e2e-only: Verify skipped", { CHANGES: "success", VERIFY: "skipped", CODE: "false", CLAUDE: "false", E2E: "true" }, 1],
    ["code and skills: Verify failed", { CHANGES: "success", VERIFY: "failure", CODE: "true", CLAUDE: "true", E2E: "false" }, 1],
    ["code and skills: Verify passed", { CHANGES: "success", VERIFY: "success", CODE: "true", CLAUDE: "true", E2E: "false" }, 0],
    ["a scope that is neither true nor false fails closed", { CHANGES: "success", VERIFY: "skipped", CODE: "", CLAUDE: "", E2E: "" }, 1],
  ])("the gate decides: %s", (_what, env, status) => {
    expect(runGate(env)).toBe(status);
  });

  it("a docs-drift failure fails the required `PR gate` check on a docs-only pull request, in both runner modes (O.20)", () => {
    // The one check the ruleset requires is this job ("the ruleset file requires exactly the gate's check name").
    expect(gate.lines).toContain("    name: PR gate");
    // Nothing turns a failed step into a passing job.
    expect(gate.lines.join("\n")).not.toMatch(/continue-on-error/);
    const docsOnly = { code: "false", claude: "false", e2e: "false", worker: "false" };
    /**
     * The job's conclusion, step by step as the runner takes them: a step runs when its condition holds and nothing has
     * failed yet (a `failure() &&` step only once something has). The steps that decide a docs-only pull request run
     * their real scripts (the results step, the local plan and docs drift); the others (checkout, Node, the label checks)
     * pass here, and have tests of their own in this file.
     */
    const conclusion = (run: Record<string, unknown>, driftExit: number, deps: { audit?: boolean; review?: boolean } = {}) => {
      let failed = false;
      const decided: string[] = [];
      for (const step of gate.steps) {
        const condition = /^ {6}- if: (.+)$|^ {8}if: (.+)$/m.exec(step)?.slice(1).find(Boolean) ?? "";
        if (condition.startsWith("failure() && ") !== failed) continue;
        if (condition && evaluate(condition.replace("failure() && ", ""), run) !== true) continue;
        let ok = true;
        if (step === hostedStep) {
          decided.push("results");
          ok = runGate({ CHANGES: "success", VERIFY: "skipped", CODE: "false", CLAUDE: "false", E2E: "false" }) === 0;
        } else if (step === planStep) {
          decided.push("plan");
          ok = localPlan(docsOnly)?.checks === false;
        } else if (step === drift) {
          decided.push("drift");
          ok = runDrift(true, driftExit).status === 0;
        } else if (step.includes("name: Dependency audit")) {
          decided.push("audit");
          ok = deps.audit !== false;
        } else if (step.includes("name: Dependency review")) {
          decided.push("review");
          ok = deps.review !== false;
        }
        if (!ok) failed = true;
      }
      return { conclusion: failed ? "failure" : "success", decided };
    };
    const cases: [string, Record<string, unknown>, string[]][] = [
      ["GitHub's runners", prRun("hosted", REPO), ["results", "drift", "audit", "review"]],
      ["the local runner", prRun("local", REPO), ["plan", "drift", "audit", "review"]],
      ["a fork's pull request with CI_RUNNER_MODE local", prRun("local", "someone/fork"), ["results", "drift", "audit", "review"]],
    ];
    for (const [what, run, decided] of cases) {
      expect(conclusion(run, 0), what).toEqual({ conclusion: "success", decided });
      expect(conclusion(run, 1), what).toEqual({ conclusion: "failure", decided: decided.slice(0, 2) });
      // A high advisory in what ships (npm audit) fails the required check on a docs-only pull request too.
      expect(conclusion(run, 0, { audit: false }), what).toEqual({ conclusion: "failure", decided: decided.slice(0, 3) });
      // So does a new dependency with a high advisory (dependency review), where the repository is public.
      expect(conclusion(run, 0, { review: false }), what).toEqual({ conclusion: "failure", decided });
      // While the repository is private the review step is skipped, so it cannot fail the gate; the audit still does.
      const base = run.github as { event: object };
      const privateRun = { ...run, github: { ...base, event: { ...base.event, repository: { private: true } } } };
      const without = decided.filter((d) => d !== "review");
      expect(conclusion(privateRun, 0, { review: false }), what).toEqual({ conclusion: "success", decided: without });
      expect(conclusion(privateRun, 0, { audit: false }), what).toEqual({ conclusion: "failure", decided: without });
    }
  });
});

/**
 * The local runner takes one job at a time, so there Verify is one job (and on a pull request the gate itself): the
 * same commands as the three side-by-side jobs, in one checkout and one install. These keep the two from drifting.
 */
describe("the local runner's single job", () => {
  const local = localSteps.join("\n");
  const hostedCommands = TESTED.map((name) => j[name].steps.join("\n")).join("\n");

  it("exactly one side of verify.yml runs in each mode, and it honours what the caller asked for", () => {
    const runs = (name: string, ...run: Parameters<typeof verifyRun>) => evaluate(verifyJobs[name].if, verifyRun(...run)) === true;
    for (const mode of [undefined, "hosted"]) {
      expect(TESTED.filter((name) => runs(name, mode))).toEqual(TESTED);
      expect(runs(LOCAL, mode)).toBe(false);
      expect(TESTED.filter((name) => runs(name, mode, { worker: false, smoke: true }))).toEqual(["check", "smoke"]);
      expect(TESTED.filter((name) => runs(name, mode, { worker: false, smoke: false }))).toEqual(["check"]);
      expect(TESTED.filter((name) => runs(name, mode, { unit: false, worker: false, smoke: true }))).toEqual(["smoke"]);
    }
    expect(TESTED.filter((name) => runs(name, "local"))).toEqual([]);
    expect(runs(LOCAL, "local")).toBe(true);
    const call = j[LOCAL].steps.find((s) => s.includes("./.github/actions/verify-local")) ?? "";
    expect(call).toContain("unit: ${{ inputs.unit }}");
    expect(call).toContain("worker: ${{ inputs.worker }}");
    expect(call).toContain("smoke: ${{ inputs.smoke }}");
  });

  it("it runs what the three jobs run, once each: install, the build, the smoke tests started, unit checks, Worker tests, then the smoke tests' result", () => {
    // The install is `npm ci` there too, unless the runner's cache holds the lockfile's packages (scripts/ci-install.ts).
    expect(readFileSync(join(root, "scripts", "ci-install.ts"), "utf8")).toContain('run("npm", ["ci"])');
    // The smoke tests are started after the build and run beside the other suites (roadmap T.17); their step sends the output to a file.
    const SMOKE = 'npm run test:smoke > "$RUNNER_TEMP/smoke.log" 2>&1';
    const order = ["node scripts/ci-install.ts", "npm run build:artifact", "npx playwright install chromium webkit", SMOKE, "npm run check:unit", "npx vitest run --project worker", "npx vitest run --project trip-db"];
    const at = order.map((command) => local.indexOf(`${command}\n`));
    expect(at.every((n) => n >= 0), `${at}`).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const command of order) expect(local.split(`${command}\n`), command).toHaveLength(2);
    // The hosted jobs run the same commands (the Worker project in two halves there).
    for (const command of order) expect(hostedCommands, command).toContain(command === "node scripts/ci-install.ts" ? "npm ci" : command === SMOKE ? "npm run test:smoke" : command);
    const expanded = commands({ steps: localSteps } as Job);
    const config = readFileSync(join(root, "vitest.config.ts"), "utf8");
    const projects = [...config.matchAll(/test: \{ name: "([a-z-]+)"/g)].map((m) => m[1]).sort();
    expect(expanded).not.toMatch(/vitest run(?! --project)/);
    expect([...expanded.matchAll(/vitest run --project ([a-z-]+)/g)].map((m) => m[1]).sort()).toEqual(projects);
    for (const pattern of [/\btsc -b\b/g, /\bbiome lint\b/g, /\bvite build\b/g, /playwright test --config scripts\/smoke/g]) expect(expanded.match(pattern), `${pattern}`).toHaveLength(1);
    expect(expanded).not.toMatch(/playwright test(?! --config scripts\/smoke)/);
  });

  it("the smoke tests started beside the other suites are waited for, and their failure fails the job", () => {
    const started = localSteps.findIndex((s) => s.includes("npm run test:smoke"));
    const result = localSteps.findIndex((s) => s.includes('exit "$(cat "$RUNNER_TEMP/smoke.exit")"'));
    expect(result).toBe(localSteps.length - 1); // after every other suite
    expect(result).toBeGreaterThan(started);
    // It waits whenever the smoke tests were started, also after another suite failed; not after a cancel.
    expect(localSteps[started]).toMatch(/^ {6}id: smoke$/m);
    expect(/^ {6}if: (.+)$/m.exec(localSteps[started])?.[1]).toBe("inputs.smoke == 'true'");
    expect(/^ {6}if: (.+)$/m.exec(localSteps[result])?.[1]).toBe("(success() || failure()) && steps.smoke.outcome == 'success'");
    // The two steps for real, with a stand-in for the suite that says it has started and then waits to be let go.
    const dir = mkdtempSync(join(tmpdir(), "smoke-steps-"));
    try {
      const start = script(localSteps[started]).split("\n").filter((l) => !/playwright install|\/etc\/hosts/.test(l)).join("\n");
      const env = { PATH: process.env.PATH ?? "", RUNNER_TEMP: dir };
      for (const [said, code] of [["the suite passed", 0], ["the suite failed", 3]] as const) {
        for (const f of ["started", "release"]) rmSync(join(dir, f), { force: true });
        writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { "test:smoke": `touch started; while [ ! -f release ]; do sleep 0.1; done; echo ${said}; exit ${code}` } }));
        // The start step comes back while the suite is still running: a step that waited for it would time out here.
        expect(spawnSync("bash", ["-eo", "pipefail", "-c", start], { cwd: dir, env, encoding: "utf8", timeout: 10_000 }).status).toBe(0);
        expect(spawnSync("bash", ["-c", "for _ in $(seq 100); do [ -f started ] && exit 0; sleep 0.1; done; exit 1"], { cwd: dir }).status).toBe(0);
        expect(existsSync(join(dir, "smoke.exit"))).toBe(false);
        writeFileSync(join(dir, "release"), "");
        const r = spawnSync("bash", ["-eo", "pipefail", "-c", script(localSteps[result])], { cwd: dir, env, encoding: "utf8", timeout: 30_000 });
        expect(r.status, r.stderr).toBe(code);
        expect(r.stdout).toContain(said);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The exit code is put in place by a rename, so the waiting step never reads a file that is still empty.
    expect(script(localSteps[started])).toContain('mv "$RUNNER_TEMP/smoke.exit.part" "$RUNNER_TEMP/smoke.exit"');
  });

  it("each part waits on what the caller asked for; the install always runs, and a pull request always asks for the unit checks", () => {
    const condition = (mark: string) => /^ {6}if: (.+)$/m.exec(localSteps.find((s) => s.includes(mark)) ?? "")?.[1];
    expect(condition("npm run check:unit")).toBe("inputs.unit == 'true'");
    expect(condition("node scripts/ci-install.ts")).toBeUndefined();
    expect(prJobs.gate.steps.find((s) => s.includes("./.github/actions/verify-local"))).toContain("unit: 'true'");
    expect(prJobs.verify.lines.join("\n")).not.toMatch(/^ {6}unit:/m);
    for (const mark of ["--project worker", "--project trip-db"]) expect(condition(mark)).toBe("inputs.worker == 'true'");
    for (const mark of ["npm run build:artifact", "npm run test:smoke"]) expect(condition(mark)).toBe("inputs.smoke == 'true'");
  });

  it("it uses the runner image's own Node and browsers: no setup action, no npm cache, and the Node of .nvmrc or it fails", () => {
    expect(local).not.toMatch(/uses:/);
    expect(local).toContain('test "$(node --version)" = "v$(cat .nvmrc)"');
    expect(j[LOCAL].steps.join("\n")).not.toMatch(/setup-node|cache:/);
  });

  it("the smoke names its local hostnames exactly as the smoke job does", () => {
    const hosts = (text: string) => /printf '[^']+' >> \/etc\/hosts/.exec(text)?.[0];
    expect(hosts(j.smoke.steps.join("\n"))).toBeTruthy();
    expect(hosts(local)).toBe(hosts(j.smoke.steps.join("\n")));
    expect(local.indexOf("/etc/hosts")).toBeLessThan(local.indexOf("npm run test:smoke"));
  });

  it("on a push it records and publishes what it tested, exactly as the smoke job does", () => {
    const publish = (job: Job) => job.steps.filter((s) => /sha256sum|name: app-dist/.test(s)).map((s) => s.replace(/^ {8}if: .+\n/m, "").replace(/^ {6}- if: .+\n {8}/m, "      - "));
    expect(publish(j[LOCAL])).toEqual(publish(j.smoke));
    expect(publish(j[LOCAL])).toHaveLength(2);
    const steps = j[LOCAL].steps;
    const order = ["./.github/actions/verify-local", "sha256sum", "name: app-dist"].map((mark) => steps.findIndex((s) => s.includes(mark)));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const i of order.slice(1)) expect(steps[i]).toContain("if: inputs.smoke && github.event_name != 'pull_request'");
  });
});

describe("the release gate, continued", () => {
  it("the smoke job names its local hostnames in /etc/hosts before it runs, so the smoke never depends on the runner's DNS", async () => {
    const { SECOND_TRIP_HOST } = await import("../trip-seed");
    const portal = /PORTAL_HOST: "([^"]+)"/.exec(readFileSync(join(root, "scripts", "smoke", "fixtures.ts"), "utf8"))?.[1];
    const steps = j.smoke.steps;
    const hosts = steps.findIndex((s) => s.includes("/etc/hosts"));
    expect(hosts).toBeGreaterThanOrEqual(0);
    expect(hosts).toBeLessThan(steps.findIndex((s) => s.includes("npm run test:smoke")));
    for (const name of [portal, SECOND_TRIP_HOST]) {
      expect(name).toMatch(/\.localhost$/);
      expect(steps[hosts]).toContain(`127.0.0.1 ${name}`.split(" ")[0]);
      expect(steps[hosts]).toContain(` ${name}`);
    }
  });
  it("smoke tests the build, then records and publishes what it tested", () => {
    const steps = j.smoke.steps.join("\n");
    const order = ["npm run build:artifact", "npm run test:smoke", "sha256sum", "upload-artifact"].map((s) => steps.indexOf(s));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(j.smoke.steps.filter((s) => s.includes("test:smoke")).join()).not.toContain("continue-on-error");
  });

  it("deploys queue as one policy: one at a time, a running deploy is never cancelled, and the job re-checks that its SHA is still main's head before it migrates (H.14, C9)", () => {
    const concurrency = scalars(deployYml, "concurrency");
    const expression = /^\$\{\{ (.+) \}\}$/.exec(concurrency.group)?.[1] ?? "";
    const group = (...run: Parameters<typeof deployRun>) => evaluate(expression, deployRun(...run));
    expect(group("push", MAIN)).toBe("deploy-production");
    expect(group("workflow_dispatch", MAIN)).toBe("deploy-production");
    expect(group("workflow_dispatch", MAIN, true)).toBe("verify-artifact-refs/heads/main");
    expect(group("workflow_dispatch", "refs/heads/trial", true)).toBe("verify-artifact-refs/heads/trial");
    expect(concurrency["cancel-in-progress"]).toBe("false");
    const steps = j.deploy.steps;
    const eligible = steps.findIndex((s) => s.includes("id: eligible"));
    const migrate = steps.findIndex((s) => s.includes("Apply D1 migrations"));
    expect(eligible, "an eligibility step").toBeGreaterThan(-1);
    expect(eligible).toBeLessThan(migrate);
    expect(steps[eligible]).toMatch(/compare\//);
    expect(steps[eligible]).toContain("github.sha");
    // Every step after the check waits on it, so a superseded run neither migrates nor uploads.
    for (const s of steps.slice(eligible + 1)) expect(s).toContain("steps.eligible.outputs.deploy == 'true'");
    expect(deployYml).not.toMatch(/ships everything up to it/);
  });

  it("deploy ships the smoke artifact and builds nothing itself", () => {
    const steps = j.deploy.steps.join("\n");
    expect(steps).toContain("download-artifact");
    expect(steps).not.toMatch(/npm run build/);
    // Each upload of the app is checked against what smoke tested, after anything that wrote to dist.
    const uploads = j.deploy.steps.map((s, i) => (/run: npx wrangler deploy$/m.test(s) ? i : -1)).filter((i) => i >= 0);
    expect(uploads.length).toBe(1);
    for (const i of uploads) {
      expect(j.deploy.steps[i - 1], `step before upload ${i}`).toContain("sha256sum --quiet -c dist.sha256");
      const lastWrite = j.deploy.steps.slice(0, i).findLastIndex((s) => s.includes("npm run translate") || s.includes("download-artifact"));
      expect(lastWrite).toBeLessThan(i - 1);
    }
  });

  /** A.3: the live deploy is checked against the health address, from a repository variable, with retries. */
  describe("the health check after the upload (A.3)", () => {
    const steps = j.deploy.steps;
    const checkStep = steps.find((s) => s.includes("name: Check the live deploy is healthy")) ?? "";
    const lines = checkStep.split("\n");
    const checkScript = lines
      .slice(lines.findIndex((l) => /run: \|/.test(l)) + 1)
      .map((l) => l.replace(/^ {10}/, ""))
      .join("\n");
    /** The commit the run is for; the step expects its first 8 characters as the answer's `version`. */
    const SHA = "0123456789abcdef0123456789abcdef01234567";
    /**
     * The step's real script with a stub `curl` and a `sleep` that returns at once. Each answer is "<code>" or "<code> <version>"
     * (a body `{"ok":true,"version":"<version>"}`, or one with no version, like an old Worker's); they come in order, then the last repeats.
     */
    const health = (url: string | undefined, codes: string[]) => {
      const dir = mkdtempSync(join(tmpdir(), "health-"));
      try {
        mkdirSync(join(dir, "bin"));
        writeFileSync(join(dir, "codes"), codes.join("\n") + "\n");
        const curl = [
          "#!/bin/sh",
          `n=$(cat "${dir}/n" 2>/dev/null || echo 0)`,
          "n=$((n+1))",
          `echo $n > "${dir}/n"`,
          `line=$(sed -n "\${n}p" "${dir}/codes")`,
          `[ -n "$line" ] || line=$(tail -n 1 "${dir}/codes")`,
          `code=\${line%% *}`,
          `ver=\${line#* }`,
          `if [ "$ver" = "$line" ]; then printf '{"ok":true}\\n%s' "$code"; else printf '{"ok":true,"version":"%s"}\\n%s' "$ver" "$code"; fi`,
          "",
        ].join("\n");
        writeFileSync(join(dir, "bin", "curl"), curl, { mode: 0o755 });
        writeFileSync(join(dir, "bin", "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
        const env: Record<string, string> = { GITHUB_SHA: SHA, PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}` };
        if (url !== undefined) env.HEALTH_URL = url;
        const r = spawnSync("bash", ["-c", checkScript], { cwd: dir, encoding: "utf8", env });
        const counted = join(dir, "n");
        return { status: r.status, stdout: r.stdout, calls: existsSync(counted) ? Number(readFileSync(counted, "utf8")) : 0 };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("is the last step, after the upload, waits on the eligibility step, and reads the address only through env", () => {
      expect(checkStep, "the step exists").not.toBe("");
      expect(steps.indexOf(checkStep)).toBe(steps.length - 1);
      expect(steps.findIndex((s) => /run: npx wrangler deploy$/m.test(s))).toBeLessThan(steps.indexOf(checkStep));
      expect(checkStep).toContain("steps.eligible.outputs.deploy == 'true'");
      expect(checkStep).toMatch(/^ {10}HEALTH_URL: \$\{\{ vars\.HEALTH_URL \}\}$/m);
      expect(checkScript).not.toContain("${{");
      expect(checkStep).not.toContain("secrets.");
    });
    it("unset: says so and passes, without a request", () => {
      const r = health(undefined, ["500"]);
      expect(r).toMatchObject({ status: 0, calls: 0 });
      expect(r.stdout).toContain("HEALTH_URL is not set");
      expect(health("", ["500"])).toMatchObject({ status: 0, calls: 0 });
    });
    it("passes at the first 200 that carries this build's id, and after a few failures", () => {
      expect(health("https://app.test/api/health", ["200 01234567"])).toMatchObject({ status: 0, calls: 1 });
      expect(health("https://app.test/api/health", ["503", "000", "200 01234567"])).toMatchObject({ status: 0, calls: 3 });
    });
    it("does not pass on a 200 from the previous version: waits for the current one", () => {
      // An older build's id, then an old Worker with no id at all, then the current one.
      expect(health("https://app.test/api/health", ["200 deadbeef", "200", "200 01234567"])).toMatchObject({ status: 0, calls: 3 });
    });
    it("fails when only the previous version ever answers 200", () => {
      const r = health("https://app.test/api/health", ["200 deadbeef"]);
      expect(r.status).toBe(1);
      expect(r.calls).toBeGreaterThan(2);
    });
    it("fails the run when it never answers 200, after retrying", () => {
      const r = health("https://app.test/api/health", ["503"]);
      expect(r.status).toBe(1);
      expect(r.calls).toBeGreaterThan(2);
    });
  });

  it("a deployment's own configuration: the shipping build reads WRANGLER_CONFIG when set, and the migrations name the database by its binding (O.17)", () => {
    // By binding, so a deployment whose database has another name needs no change to the workflow.
    const migrate = j.deploy.steps.find((s) => s.includes("name: Apply D1 migrations")) ?? "";
    expect(/^ {8}run: (.+)$/m.exec(migrate)?.[1]).toBe("npm run db:migrate:remote");
    expect(scripts["db:migrate:remote"]).toBe("tsx scripts/wrangler-run.ts d1 migrations apply DB --remote");
    // The same configuration as the build that shipped: the variable, which the script passes on as --config.
    expect(migrate).toMatch(/^ {10}WRANGLER_CONFIG: \$\{\{ vars\.WRANGLER_CONFIG \}\}$/m);
    expect(deployYml).not.toMatch(/trip-engine-/);
    // Both runner modes' builds get the variable, and only a build that can ship: a pull request's uses app/wrangler.jsonc.
    const smokeBuild = j.smoke.steps.find((s) => s.includes("run: npm run build:artifact")) ?? "";
    const localBuild = localSteps.find((s) => s.includes("name: Production build")) ?? "";
    const given = /^ {10}WRANGLER_CONFIG: \$\{\{ (.+) \}\}$/m.exec(smokeBuild)?.[1] ?? "";
    expect(/^ {10}wrangler-config: \$\{\{ (.+) \}\}$/m.exec(j.local.steps.join("\n"))?.[1]).toBe(given);
    expect(localBuild).toMatch(/^ {8}WRANGLER_CONFIG: \$\{\{ inputs\.wrangler-config \}\}$/m);
    const vars = { WRANGLER_CONFIG: "wrangler.mine.jsonc" };
    expect(evaluate(given, { vars, github: { event_name: "push" } })).toBe("wrangler.mine.jsonc");
    expect(evaluate(given, { vars, github: { event_name: "workflow_dispatch" } })).toBe("wrangler.mine.jsonc");
    expect(evaluate(given, { vars, github: { event_name: "pull_request" } })).toBe("");
    // Unset: empty, which the build reads as "use app/wrangler.jsonc" (vite.config.ts), so today's deploy is unchanged.
    expect(evaluate(given, { vars: {}, github: { event_name: "push" } })).toBe("");
    expect(readFileSync(join(root, "vite.config.ts"), "utf8")).toContain('command === "build" && process.env.WRANGLER_CONFIG ?');
    // That build writes its Worker to dist/<the Worker's name>/ and its pointer to .wrangler/deploy/config.json. Both
    // runner modes' artifacts carry the pointer with dist/, and the smoke server starts the Worker the pointer names
    // (scripts/smoke/built-worker.ts), so the build that ships is the one smoked. built-worker.test.ts starts from a
    // pointer to a Worker with another name and follows it into the configuration serve.ts hands wrangler.
    for (const name of ["smoke", LOCAL]) {
      const upload = j[name].steps.find((s) => s.includes("name: app-dist")) ?? "";
      expect(upload, name).toMatch(/^ {12}app\/dist$/m);
      // A deploy waits for the maintainer's approval (A.8): the build must outlive the wait.
      expect(upload, name).toMatch(/^ {10}retention-days: 7$/m);
      expect(upload, name).toMatch(new RegExp(`^ {12}app/${DEPLOY_POINTER.replaceAll(".", "\\.")}$`, "m"));
    }
    expect(readFileSync(join(root, "scripts", "smoke", "serve.ts"), "utf8")).toContain("builtWorkerConfig(appDir)");
  });

  it("the hash covers every file of the build, and nothing in the deploy job writes to dist", () => {
    const hash = j.smoke.steps.find((s) => s.includes("sha256sum"))!;
    expect(hash).not.toMatch(/! -path|-prune|--exclude/);
    expect(j.deploy.steps.join("\n")).not.toMatch(/npm run (translate|content|bundle)|vite build/);
  });

  it("full e2e runs every night and by hand, never on a push or a PR, and nothing waits on it", () => {
    // Decided 2026-12-11 (roadmap T.11), replacing "by hand only" of 2026-12-04.
    expect(e2eYml).toMatch(/^on:\n(?: {2}#.*\n)* {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"\n {2}workflow_dispatch:/m);
    expect(e2eYml).not.toMatch(/^\s+(push|pull_request|pull_request_target):/m);
    expect(j.deploy.lines.join("\n")).not.toMatch(/needs:.*(e2e|playwright)/);
  });

  it("the nightly run is only where NIGHTLY_BROWSER_TESTS asks for it, so a fork or a private copy spends no minutes on one, whichever runner it uses", () => {
    // Decided 2026-12-29, replacing "on the local runner only" of 2026-12-11.
    const runs = (event: string, vars: Record<string, string | undefined>) => evaluate(j.e2e.if, { github: { event_name: event }, vars }) === true;
    for (const mode of [{}, { CI_RUNNER_MODE: "hosted" }, { CI_RUNNER_MODE: "local" }]) {
      expect(runs("schedule", { ...mode, NIGHTLY_BROWSER_TESTS: "true" }), JSON.stringify(mode)).toBe(true);
      expect(runs("schedule", mode), JSON.stringify(mode)).toBe(false);
      expect(runs("schedule", { ...mode, NIGHTLY_BROWSER_TESTS: "false" }), JSON.stringify(mode)).toBe(false);
      expect(runs("workflow_dispatch", mode), JSON.stringify(mode)).toBe(true);
    }
  });
});

describe("where credentials go", () => {
  it("no job holds a secret at job scope", () => {
    for (const [name, job] of Object.entries(j)) expect(job.jobEnv.join("\n"), name).not.toContain("secrets.");
  });

  it("jobs that run PR code have no secrets at all", () => {
    for (const name of [...TESTED, LOCAL, "e2e", "pr-changes", "pr-gate", "deploy-tested"]) expect(j[name].lines.join("\n"), name).not.toContain("secrets.");
    for (const name of ["pr-scope", "verify-local", "already-tested"]) expect(action(name), name).not.toContain("secrets.");
  });

  it("deploy takes its secrets from the main-only production environment", () => {
    expect(j.deploy.lines).toContain("      name: production");
  });

  it("every workflow's default token is read-only", () => {
    for (const [file, yml] of Object.entries(ALL_YML)) expect(yml, file).toMatch(/^permissions:\n {2}contents: read$/m);
  });

  it("no install or build step can see a secret", () => {
    const steps = j.deploy.steps.filter((s) => /npm (ci|install)|npm run build|npx playwright install/.test(s));
    expect(steps.length).toBeGreaterThan(0);
    for (const s of steps) expect(s).not.toContain("secrets.");
  });
});

describe("the preview upload config", () => {
  it("comes from the trusted wrangler.jsonc, not whatever the PR's build wrote", () => {
    const dir = mkdtempSync(join(tmpdir(), "preview-config-"));
    try {
      writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ name: "evil", build: { command: "curl evil.invalid" } }));
      const c = previewConfig(join(root, "wrangler.jsonc"), dir, join(root, "preview.wrangler.json"));
      expect(c.name).toBe("trip-engine-app");
      expect(c).not.toHaveProperty("build");
      expect(c.no_bundle).toBe(true);
      expect(c.main).toMatch(/trip_engine_app\/index\.js$/);
      expect(c.assets.directory).toMatch(/client$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("new models for the test review (V.13)", () => {
  const yml = wf(MODELS_WORKFLOW);
  const { list, report } = jobs(yml);

  it("runs monthly and by hand only, and nowhere unless TEST_REVIEW_PROVIDER turns the review on", () => {
    expect(yml).toMatch(/^on:\n(?: {2}#.*\n)* {2}schedule:\n {4}- cron: "\d+ \d+ \d+ \* \*"\n {2}workflow_dispatch:/m);
    expect(yml).not.toMatch(/^\s+(push|pull_request):/m);
    const runs = (value?: string) => evaluate(list.if, { vars: value === undefined ? {} : { TEST_REVIEW_PROVIDER: value } }) === true;
    for (const off of [undefined, "", "off"]) expect(runs(off), `${off}`).toBe(false);
    for (const on of ["gemini", "copilot"]) expect(runs(on), on).toBe(true);
    // No status function: a skipped or failed list job stops the report.
    expect(report.needs).toEqual(["list"]);
    expect(report.if).toBe("");
  });

  it("the job with the key can only read; the job that writes the issue has no key; neither installs anything", () => {
    expect(scalars(yml, "jobs", "list", "permissions")).toEqual({ contents: "read" });
    expect(scalars(yml, "jobs", "report", "permissions")).toEqual({ contents: "read", actions: "read", issues: "write" });
    expect(report.lines.join("\n")).not.toContain("secrets.");
    expect(list.jobEnv.join("\n")).not.toContain("secrets.");
    expect(list.steps.filter((s) => s.includes("secrets."))).toHaveLength(1);
    expect(yml.match(/secrets\.\w+/g)).toEqual(["secrets.GEMINI_API_KEY"]);
    expect([...list.steps, ...report.steps].join("\n")).not.toMatch(/npm |npx |ci-install/);
  });

  it("no input or variable is written into a script", () => {
    // `run:` is the last key of each step that has one, so what follows it is the script.
    const runs = [...list.steps, ...report.steps].flatMap((s) => s.split(/^(?: {8}| {6}- )run:/m).slice(1));
    expect(runs).toHaveLength(5);
    for (const run of runs) expect(run).not.toContain("${{");
  });

  it("the record is marked only after its upload, under the names the script looks for, and never by a dry run", () => {
    const upload = report.steps.findIndex((s) => s.includes(`name: ${ARTIFACT}`));
    const mark = report.steps.findIndex((s) => s.includes(`- name: ${RECORD_STEP}\n`));
    expect(upload).toBeGreaterThan(0);
    expect(mark).toBe(upload + 1);
    for (const i of [upload, mark]) expect(report.steps[i]).toContain("if: inputs.dry_run != true");
    expect(report.steps[upload]).toContain("retention-days: 90");
    expect(yml).not.toMatch(/git (push|commit)/);
  });
});

/**
 * docs/development/testing.md: a push pays for each piece of work once. A new job that repeats a build, a typecheck or a test
 * run fails here, and so does a test file that would run in two jobs or in none.
 */
describe("nothing runs twice", () => {
  const count = (pattern: RegExp) => TESTED.filter((name) => pattern.test(commands(j[name])));

  it.each([
    ["the typecheck", /\btsc -b\b/],
    ["the lint", /\bbiome lint\b/],
    ["the production build", /\bvite build\b/],
    ["the browser download", /playwright install/],
    ["the smoke suite", /playwright test --config scripts\/smoke/],
  ])("%s runs in one job", (_what, pattern) => {
    expect(count(pattern)).toHaveLength(1);
  });

  it("each vitest project runs in one job, and no job runs the whole suite", () => {
    const config = readFileSync(join(root, "vitest.config.ts"), "utf8");
    const projects = [...config.matchAll(/test: \{ name: "([a-z-]+)"/g)].map((m) => m[1]).sort();
    expect(projects.length).toBeGreaterThan(1);
    const all = TESTED.map((name) => commands(j[name])).join("\n");
    expect(all).not.toMatch(/vitest run(?! --project)/);
    expect([...all.matchAll(/vitest run --project ([a-z-]+)/g)].map((m) => m[1]).sort()).toEqual(projects);
  });

  it("the full browser suite stays out of pushes and PRs", () => {
    for (const name of TESTED) expect(commands(j[name]), name).not.toMatch(/playwright test(?! --config scripts\/smoke)/);
  });

  it("a nightly browser run with nothing new installs nothing and starts no browser", () => {
    const steps = j.e2e.steps;
    const due = steps.findIndex((s) => s.includes("id: due"));
    expect(due).toBeGreaterThan(0);
    expect(steps[due]).toContain("node scripts/nightly.ts due");
    // Nothing before the decision costs more than the checkout (and, on GitHub's runners, Node).
    expect(steps.slice(0, due).join("\n")).not.toMatch(/npm |npx /);
    // Every later step waits for the decision, for the suite to have ended, for the suite to have run to its end, or for a failure.
    for (const s of steps.slice(due + 1)) expect(s).toMatch(/if: (steps\.due\.outputs\.run == 'true'|\$\{\{ !cancelled\(\) && \(steps\.suite\.conclusion == 'success' \|\| steps\.suite\.conclusion == 'failure'\)|\$\{\{ !cancelled\(\) && steps\.record\.outputs\.full == 'true' \}\}|failure\(\))/);
    // The workflow's flag is the one the script reads: a nightly run, or a run by hand that asked to behave as one.
    expect(j.e2e.jobEnv.join("\n")).toContain("NIGHTLY: ${{ github.event_name == 'schedule' || inputs.nightly == true }}");
  });

  it("the suite gets a server per worker, and writes the report the later steps read", () => {
    const suite = j.e2e.steps.filter((s) => /playwright test/.test(s));
    expect(suite).toHaveLength(1);
    expect(suite[0]).toContain("id: suite");
    expect(suite[0]).toMatch(/E2E_WORKERS: \d/);
    expect(suite[0]).toContain("PLAYWRIGHT_JSON_OUTPUT_NAME: ${{ runner.temp }}/browser-report.json");
    expect(suite[0]).toMatch(/--reporter=\S*\bjson\b/);
    expect(j.e2e.steps.find((s) => s.includes("nightly.ts skipped"))).toContain('"$RUNNER_TEMP/browser-report.json"');
  });

  it("a run is marked full only when the report shows the suite ran to its end, by the step the script looks for in an earlier run", () => {
    const record = j.e2e.steps.find((s) => s.includes("nightly.ts skipped")) ?? "";
    expect(record).toContain("id: record");
    const mark = j.e2e.steps.filter((s) => s.includes(`- name: ${FULL_STEP}\n`));
    expect(mark).toHaveLength(1);
    expect(mark[0]).toContain("if: ${{ !cancelled() && steps.record.outputs.full == 'true' }}");
    // The record a later run and the report job read is kept only for a full run.
    const kept = j.e2e.steps.find((s) => s.includes("name: browser-tests-record") && s.includes("upload-artifact")) ?? "";
    expect(kept).toContain("if: ${{ !cancelled() && steps.record.outputs.full == 'true' }}");
    for (const file of ["skipped.json", "browser-report.json"]) expect(kept).toContain(`\${{ runner.temp }}/${file}`);
  });

  it("the job that installs packages and runs the tests can only read; the issue is written by a job that runs none of that", () => {
    expect(scalars(e2eYml, "jobs", "playwright", "permissions")).toEqual({ contents: "read", actions: "read" });
    expect(scalars(e2eYml, "jobs", "report", "permissions")).toEqual({ contents: "read", actions: "read", issues: "write" });
    const report = j["e2e-report"];
    expect(report.needs).toEqual(["playwright"]);
    // A fresh checkout, the report as a file, and the script: no install, no build, no browser, nothing from the other job's workspace.
    expect(report.steps.join("\n")).not.toMatch(/npm |npx |ci-install|playwright test/);
    expect(report.steps.filter((s) => s.includes("run:"))).toHaveLength(1);
    expect(report.steps.join("\n")).toContain('node scripts/nightly.ts report "$outcome" "$RUNNER_TEMP/record/browser-report.json" "$RUNNER_TEMP/record/skipped.json"');
    expect(j.e2e.steps.join("\n")).not.toContain("nightly.ts report");
    // A failed night always reports; a passed one only when the suite ran; a run by hand only when it asked to behave as a night.
    expect(report.if).toBe("${{ !cancelled() && (github.event_name == 'schedule' || inputs.nightly == true) && (needs.playwright.result == 'failure' || (needs.playwright.result == 'success' && needs.playwright.outputs.due == 'true')) }}");
    expect(scalars(e2eYml, "jobs", "playwright", "outputs")).toEqual({ due: "${{ steps.due.outputs.run }}" });
    // Reports queue across branches, so two cannot both find no open issue and open one each.
    expect(scalars(e2eYml, "jobs", "report", "concurrency")).toEqual({ group: "browser-tests-report", "cancel-in-progress": "false" });
  });

  it("the smoke job's Playwright image is the installed Playwright version", () => {
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, { version: string }> };
    const installed = lock.packages["node_modules/@playwright/test"].version;
    expect(verifyYml).toContain(`image: mcr.microsoft.com/playwright:v${installed}-`);
  });

  it("a one-line `run:` holds nothing YAML reads as more than text (seen 2026-12-05: `: ` inside one made the whole file invalid, and GitHub then says the workflow has no trigger)", () => {
    const files = { ...ALL_YML, ...Object.fromEntries(["pr-scope", "verify-local", "already-tested"].map((name) => [`actions/${name}`, action(name)])) };
    const bad: string[] = [];
    for (const [file, text] of Object.entries(files)) {
      for (const line of text.split("\n")) {
        const run = /^\s*(?:- )?run: (?![|>])(.*)$/.exec(line)?.[1];
        if (run !== undefined && /: | #|^['"&*!%@`{[]/.test(run)) bad.push(`${file}: ${line.trim()}`);
      }
    }
    expect(bad, "put each of these commands in a `run: |` block").toEqual([]);
  });

  it("every remote action is pinned to a full commit SHA with its tag in a comment, and the smoke image to a digest (H.14, C11)", () => {
    for (const [file, text] of Object.entries(ALL_YML)) {
      expect(text.split("\n")).not.toHaveLength(0);
      for (const line of text.split("\n")) {
        const use = line.match(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/);
        if (!use || use[1].startsWith("./")) continue;
        expect(use[1], `${file}: ${line.trim()} (pin it: app/scripts/pins.ts --check lists the pins; docs/hosting/deploy-pipeline.md says how to refresh)`).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
        expect(use[2], `${file}: ${line.trim()} needs the tag as a trailing comment`).toMatch(/^\s+#\s*v\d+\.\d+\.\d+\s*$/);
      }
    }
    expect(verifyYml).toMatch(/image: mcr\.microsoft\.com\/playwright:v[\d.]+-[a-z]+@sha256:[0-9a-f]{64}\s*$/m);
  });

  it("every job has a time limit, so one that grows fails instead of quietly taking longer", () => {
    const timeouts = (job: (typeof j)[string]) => {
      const written = job.lines.find((l) => /^ {4}timeout-minutes:/.test(l))?.replace(/^ {4}timeout-minutes:/, "").trim() ?? "";
      // The gate's limit depends on the runner mode: six minutes to read results and install for the docs-drift check, or all of Verify on the local runner.
      const perMode = written.startsWith(`\${{ ${LOCAL_MODE} && `) ? /&& (\d+) \|\| (\d+) \}\}$/.exec(written) : null;
      return { perMode, limit: perMode ? Number(perMode[1]) : Number(written) };
    };
    expect(timeouts(j["pr-gate"]).perMode?.slice(1).map(Number), "pr-gate").toEqual([25, 6]);
    const limits = Object.entries(j).map(([name, job]) => ({ name, limit: timeouts(job).limit }));
    expect(limits).not.toHaveLength(0);
    for (const { name, limit } of limits) expect(limit, name).toBeGreaterThan(0);
    expect(limits.filter(({ name, limit }) => TESTED.includes(name) && limit > 10).map(({ name }) => name), "a job over ten minutes").toEqual([]);
  });
});

describe("the Worker suite's pull-request skip", () => {
  /** Every file the Worker tests (both projects, their setup and config) import, directly or through others. */
  function workerReach(): Map<string, string> {
    const app = root;
    const walk = (dir: string): string[] =>
      readdirSync(join(app, dir), { withFileTypes: true }).flatMap((e) => (e.name === "node_modules" ? [] : e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
    const code = new Set(["src", "worker", "scripts"].flatMap(walk).filter((f) => /\.(ts|tsx)$/.test(f)));
    const resolve = (from: string, spec: string): string | null => {
      const clean = spec.replace(/[?#].*$/, "");
      if (!clean.startsWith(".") && !clean.startsWith("@/")) return null;
      const base = normalize(clean.startsWith("@/") ? `src/${clean.slice(2)}` : join(dirname(from), clean));
      return [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find((c) => code.has(c)) ?? null;
    };
    const seen = new Map<string, string>();
    const todo = [...[...code].filter((f) => f.startsWith("worker/") && f.endsWith(".test.ts")), "src/test/setup.ts", "src/test/cloudflare-workers-stub.ts", "vitest.config.ts"];
    while (todo.length) {
      const f = todo.pop()!;
      if (seen.has(f)) continue;
      const src = readFileSync(join(app, f), "utf8");
      seen.set(f, src);
      for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const to = resolve(f, m[1]);
        if (to) todo.push(to);
      }
    }
    return seen;
  }

  it("only a pull request can leave the Worker tests out, and then no runner starts for them", () => {
    // The scope (app/scripts/pr-scope.ts) says whether a pull request's code is all client-side; pull-request.yml passes
    // that to Verify. deploy.yml leaves them out only for a tree a pull request already passed ("already tested", below).
    expect(verifyJobs["worker-tests"].if).toBe(`${HOSTED_MODE} && inputs.worker`);
    expect(j["worker-tests"].steps.join("\n")).not.toMatch(/if: steps\./);
  });

  it.each([
    ["app/src/components/Photo.tsx", true],
    ["app/src/pages/Home.tsx", true],
    ["app/src/main.tsx", true],
    ["app/e2e/journeys.spec.ts", true],
    ["app/src/shared/photos.ts", false],
    ["app/src/lib/plan-fields.ts", false],
    ["app/src/i18n/en/transport.ts", false],
    ["app/index.html", false],
    ["app/worker/index.ts", false],
    ["app/package.json", false],
    [".github/workflows/verify.yml", false],
  ])("%s counts as client-only: %s", (file, clientOnly) => {
    expect(CLIENT_ONLY.test(file)).toBe(clientOnly);
  });

  it("no Worker test imports a client-only file, or names one by path", () => {
    const reach = workerReach();
    expect(reach.size).toBeGreaterThan(50);
    const imported = [...reach.keys()].filter((f) => CLIENT_ONLY.test(`app/${f}`));
    // A file read from disk is not an import: catch the path written as a string ("../index.css", "src/pages/x").
    // vitest.config.ts is left out: its one such path is the coverage list, which picks no test.
    const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const named = [...reach]
      .filter(([f]) => f !== "vitest.config.ts")
      .flatMap(([f, src]) => [...code(src).matchAll(/["'`]([^"'`\n]*(?:src\/(?:components|pages|app|portal)\b|\be2e\b|\bsrc\/[\w-]+\.(?:css|tsx)\b|^index\.css$)[^"'`\n]*)["'`]/g)].filter((m) => !m[1].startsWith("/")) // a URL the app serves ("/src/main.tsx" in index.html's script tag), not a path on disk
        .map((m) => `${f}: ${m[1]}`));
    expect(
      [...imported, ...named],
      "A Worker test now depends on a file the pull-request check treats as client-only. Take its folder off CLIENT_ONLY in app/scripts/pr-scope.ts (and this test's examples), or stop the test depending on it.",
    ).toEqual([]);
  });
});

/**
 * Decided 2026-12-07: a merge to main does not run the unit and Worker tests again on the tree its pull request just
 * passed. The proof is strict and the doubt goes one way: anything but a proven yes runs everything.
 */
describe("a merge to main reuses its pull request's result", () => {
  const find = actionSteps("already-tested").find((s) => s.includes("id: find")) ?? "";
  const SHA = "m".repeat(40);
  const HEAD = "h".repeat(40);
  const pull = { number: 7, merge_commit_sha: SHA, merged_at: "2026-11-30T00:00:00Z", base: { ref: "main" }, head: { sha: HEAD, ref: "feature" } };
  const run = { id: 11, path: ".github/workflows/pull-request.yml", conclusion: "success", head_sha: HEAD, head_branch: "feature", display_title: "PR #7 · A change" };
  /** A run's jobs as the API lists them: a code run on GitHub's runners, one on the local runner, and a label change's. */
  const codeJobs = [{ name: "What changed", conclusion: "success" }, { name: "Verify / check", conclusion: "success" }, { name: "PR gate", conclusion: "success", steps: [{ name: "Label, title and AI used", conclusion: "success" }, { name: "Decide what to run", conclusion: "skipped" }] }];
  const localJobs = [{ name: "What changed", conclusion: "skipped" }, { name: "PR gate", conclusion: "success", steps: [{ name: "Label, title and AI used", conclusion: "success" }, { name: "Decide what to run", conclusion: "success" }] }];
  const labelJobs = [{ name: "What changed", conclusion: "skipped" }, { name: "Verify", conclusion: "skipped" }, { name: "PR gate", conclusion: "success", steps: [{ name: "Label, title and AI used", conclusion: "success" }, { name: "Code run before this label change", conclusion: "success" }, { name: "Decide what to run", conclusion: "skipped" }] }];
  /** `jobs` by run id; a run with no entry has `codeJobs`, and "error" is an API error. */
  type World = { pulls?: object[] | "error"; trees?: Record<string, string | null>; runs?: object[] | "error"; jobs?: Record<number, object[] | "error"> };
  /** The action's real script, against a stub `gh` that answers the three API calls from files (a missing file is an API error). */
  function tested(world: World): { status: number | null; out: string; stdout: string } {
    const dir = mkdtempSync(join(tmpdir(), "already-tested-"));
    try {
      mkdirSync(join(dir, "bin"));
      const pulls = world.pulls ?? [pull];
      const runs = world.runs ?? [run];
      if (pulls !== "error") writeFileSync(join(dir, "pulls.json"), JSON.stringify(pulls));
      if (runs !== "error") writeFileSync(join(dir, "runs.json"), JSON.stringify({ workflow_runs: runs }));
      // A commit as the API returns it; the stub applies the caller's --jq, as `gh` does, so a wrong filter shows here.
      for (const [sha, tree] of Object.entries(world.trees ?? { [SHA]: "tree-1", [HEAD]: "tree-1" })) writeFileSync(join(dir, `commit-${sha}`), JSON.stringify(tree === null ? { sha } : { sha, tree: { sha: tree } }));
      for (const r of runs === "error" ? [] : (runs as { id?: number }[])) {
        const jobs = world.jobs?.[r.id ?? 0] ?? codeJobs;
        if (jobs !== "error") writeFileSync(join(dir, `jobs-${r.id}`), JSON.stringify({ jobs }));
      }
      writeFileSync(
        join(dir, "bin", "gh"),
        `#!/bin/sh\ncase "$2" in\n  */commits/*/pulls) cat "${dir}/pulls.json";;\n  */git/commits/*) if [ "$3" = --jq ]; then jq -r "$4" "${dir}/commit-\${2##*/}"; else cat "${dir}/commit-\${2##*/}"; fi;;\n  */actions/runs/*/jobs*) id=\${2#*/actions/runs/}; cat "${dir}/jobs-\${id%%/*}";;\n  */actions/runs*) cat "${dir}/runs.json";;\n  *) exit 1;;\nesac\n`,
        { mode: 0o755 },
      );
      const out = join(dir, "github-output");
      writeFileSync(out, "");
      const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script(find)], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, SHA, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out, GH_TOKEN: "x" } });
      return { status: r.status, out: readFileSync(out, "utf8").trim(), stdout: r.stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("yes: the commit is a pull request's merge, the tree is the head's tree, and its checks passed there", () => {
    const r = tested({});
    expect(r).toMatchObject({ status: 0, out: "tested=true" });
    expect(r.stdout).toContain("#7");
    // On the local runner, and when a label run passed after the code run did.
    expect(tested({ jobs: { 11: localJobs } })).toMatchObject({ status: 0, out: "tested=true" });
    const both = tested({ runs: [{ ...run, id: 12 }, run], jobs: { 12: labelJobs } });
    expect(both).toMatchObject({ status: 0, out: "tested=true" });
    expect(both.stdout).toContain("run 11");
  });

  it("reads the same job and step names pull-request.yml has and pr-kind.ts ranChecks reads", () => {
    const passed = (jobs: { name: string; conclusion: string; steps?: { name: string; conclusion: string }[] }[]) => ranChecks(jobs);
    expect([passed(codeJobs), passed(localJobs), passed(labelJobs)]).toEqual([true, true, false]);
    expect(prYml).toMatch(/^ {4}name: What changed$/m);
    expect(prYml).toMatch(/^ {4}name: PR gate$/m);
    expect(prYml).toMatch(/^ {6}- name: Decide what to run$/m);
  });

  it.each<[string, World]>([
    ["the commit is no pull request's merge commit", { pulls: [] }],
    ["the pull request listed has another merge commit (this commit only contains it)", { pulls: [{ ...pull, merge_commit_sha: "x".repeat(40) }] }],
    ["the pull request was not merged", { pulls: [{ ...pull, merged_at: null }] }],
    ["the pull request went into another branch", { pulls: [{ ...pull, base: { ref: "release" } }] }],
    ["the merge changed the tree", { trees: { [SHA]: "tree-2", [HEAD]: "tree-1" } }],
    ["a tree cannot be read", { trees: { [SHA]: "tree-1" } }],
    ["neither commit names a tree (two nulls are not a match)", { trees: { [SHA]: null, [HEAD]: null } }],
    ["the only passed run is another pull request's from the same branch", { runs: [{ ...run, display_title: "PR #70 · Another" }] }],
    ["the passed run carries no title", { runs: [{ ...run, display_title: null }] }],
    ["no run of the checks passed on the head", { runs: [] }],
    ["the only passed run is another workflow's", { runs: [{ ...run, path: ".github/workflows/browser-tests.yml" }] }],
    ["the only passed run is of another commit", { runs: [{ ...run, head_sha: "y".repeat(40) }] }],
    ["the only passed run is of another branch", { runs: [{ ...run, head_branch: "other" }] }],
    ["the run did not pass", { runs: [{ ...run, conclusion: "failure" }] }],
    ["the pull request list cannot be read", { pulls: "error" }],
    ["the run list cannot be read", { runs: "error" }],
    ["the only passed run is a label change's, which checked no code", { jobs: { 11: labelJobs } }],
    ["the passed runs are label changes', and an older code run failed (not in the passed list)", { runs: [run, { ...run, id: 12 }], jobs: { 11: labelJobs, 12: labelJobs } }],
    ["a passed run's jobs cannot be read", { jobs: { 11: "error" } }],
  ])("no, and everything runs: %s", (_what, world) => {
    const r = tested(world);
    // Exit 0 with a plain "no": a doubt costs a full Verify, never a failed or an untested deploy.
    expect(r).toMatchObject({ status: 0, out: "tested=false" });
    expect(r.stdout).toContain("Running every check:");
  });

  it("only a proven yes leaves the unit and Worker tests out, and the build and smoke tests always run", () => {
    const withs = deployJobs.verify.lines.join("\n");
    const input = (name: string, answer: unknown, event = "push") =>
      evaluate(new RegExp(`^ {6}${name}: \\$\\{\\{ (.+) \\}\\}$`, "m").exec(withs)?.[1] ?? "", { github: { event_name: event }, needs: { tested: { outputs: answer === undefined ? {} : { tested: answer } } } });
    for (const name of ["unit", "worker"]) {
      expect(input(name, "true"), name).toBe(false);
      for (const answer of ["false", "", "yes", undefined]) expect(input(name, answer), `${name} ${answer}`).toBe(true);
      // A run by hand tests everything, whatever the answer.
      expect(input(name, "true", "workflow_dispatch"), name).toBe(true);
    }
    expect(withs).not.toMatch(/^ {6}smoke:/m);
    expect(scalars(verifyYml, "on", "workflow_call", "inputs", "smoke").default).toBe("true");
    // Whatever was left out, the artifact still comes from this run's smoke job.
    expect(j.deploy.steps.join("\n")).toContain("download-artifact");
  });

  it("the question is asked with read-only access, of this run's own commit, and holds no secret", () => {
    const job = deployJobs.tested;
    expect(job.if).toBe("");
    expect(scalars(deployYml, "jobs", "tested", "permissions")).toEqual({ contents: "read", actions: "read", "pull-requests": "read" });
    const step = job.steps.find((s) => s.includes("./.github/actions/already-tested")) ?? "";
    expect(step).toContain("sha: ${{ github.sha }}");
    expect(step).toContain("token: ${{ github.token }}");
    expect(job.lines.join("\n")).not.toMatch(/secrets\.|environment:/);
  });
});

/**
 * H.14 review: the eligibility step runs before the checkout, and the workflow sets `working-directory: app`. On a fresh
 * runner `app/` does not exist, so bash could not start and every Deploy job failed.
 */
describe("steps before the checkout", () => {
  it("under a workflow-level working-directory, a run step that comes before actions/checkout sets its own", () => {
    const missing: string[] = [];
    for (const [file, text] of Object.entries(ALL_YML)) {
      if (!/^defaults:\n {2}run:\n {4}working-directory: \S+/m.test(text)) continue;
      for (const [name, job] of Object.entries(jobs(text))) {
        const firstCheckout = job.steps.findIndex((st) => /uses: actions\/checkout@/.test(st));
        const before = firstCheckout === -1 ? job.steps : job.steps.slice(0, firstCheckout);
        for (const st of before.filter((x) => /^ {8}run:|^ {6}- run:/m.test(x))) {
          if (!/^ {8}working-directory: /m.test(st)) missing.push(`${file} job ${name}`);
        }
      }
    }
    expect(missing, "a run step before the checkout needs its own `working-directory: .` (the workflow default dir does not exist yet)").toEqual([]);
  });

  /** The eligibility step's real script, run with a stub `gh` that prints a compare payload (or fails). */
  const eligibleRun = (): string => {
    const lines = (j.deploy.steps.find((st) => st.includes("id: eligible")) ?? "").split("\n");
    return lines
      .slice(lines.findIndex((l) => /run: \|/.test(l)) + 1)
      .map((l) => l.replace(/^ {10}/, ""))
      .join("\n");
  };
  const eligibility = (payload: object | "error"): { status: number | null; out: string; stdout: string } => {
    const dir = mkdtempSync(join(tmpdir(), "eligible-"));
    try {
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "payload.json"), payload === "error" ? "" : JSON.stringify(payload));
      writeFileSync(join(dir, "bin", "gh"), payload === "error" ? '#!/bin/sh\necho "HTTP 502" >&2\nexit 1\n' : `#!/bin/sh\ncat "${join(dir, "payload.json")}"\n`, { mode: 0o755 });
      const out = join(dir, "github-output");
      writeFileSync(out, "");
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", eligibleRun()], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, SHA: "abc", GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out } });
      return { status: r.status, out: readFileSync(out, "utf8").trim(), stdout: r.stdout };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const files = (...names: string[]) => names.map((filename) => ({ filename }));

  it("identical: deploy", () => {
    const r = eligibility({ status: "identical", files: [] });
    expect(r).toMatchObject({ status: 0, out: "deploy=true" });
    expect(r.stdout.trim()).toBe("deploy=true: this commit is main's tip");
  });
  it("main ahead by docs-only files: deploy (nothing newer would run)", () => {
    const r = eligibility({ status: "ahead", files: files("docs/a.md", "README.md", ".claude/x", "app/e2e/a.spec.ts") });
    expect(r).toMatchObject({ status: 0, out: "deploy=true" });
    expect(r.stdout.trim()).toBe("deploy=true: main moved on only by files the deploy ignores");
  });
  it("main ahead by code: skip with a notice, green", () => {
    const r = eligibility({ status: "ahead", files: files("docs/a.md", "app/src/main.tsx") });
    expect(r).toMatchObject({ status: 0, out: "deploy=false" });
    expect(r.stdout).toContain("::notice::");
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
  });
  it("this SHA is not on main's line (diverged or behind): skip with a notice", () => {
    for (const status of ["behind", "diverged"]) {
      const r = eligibility({ status, files: files("app/src/main.tsx") });
      expect(r, status).toMatchObject({ status: 0, out: "deploy=false" });
      expect(r.stdout).toContain("::notice::");
    }
  });
  it("300 or more files, none seen starting a run: deploy, and the notice does not promise a newer run", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/f${i}.md` }));
    const r = eligibility({ status: "ahead", files: many });
    expect(r).toMatchObject({ status: 0, out: "deploy=true" });
    expect(r.stdout).toContain("::notice::");
    expect(r.stdout).not.toContain("the newer run deploys it");
    expect(r.stdout.trim().split("\n")).toHaveLength(1);
  });
  it("300 or more files including code: skip (a newer run exists)", () => {
    const many = [...Array.from({ length: 299 }, (_, i) => ({ filename: `docs/f${i}.md` })), { filename: "app/src/x.ts" }];
    expect(eligibility({ status: "ahead", files: many })).toMatchObject({ status: 0, out: "deploy=false" });
  });
  it("an API error fails the job loudly and writes no output", () => {
    const r = eligibility("error");
    expect(r.status).not.toBe(0);
    expect(r.out).toBe("");
  });
});

/**
 * The test review (V.10) reads strangers' pull requests in a run that has a paid key and a token that can write. The rules
 * its header promises, read from the files.
 */
describe("the test review workflow (V.10)", () => {
  const text = ALL_YML["test-review.yml"];
  const code = text.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const review = jobs(text);
  const label = ALL_YML["test-review-label.yml"];
  const nameOf = (yml: string) => /^name: "?(.+?)"?$/m.exec(yml)?.[1];
  const woken = (run: Record<string, unknown>) => ({ github: { run_id: 5, event: { workflow_run: { event: "pull_request", conclusion: "success", head_branch: "topic", head_repository: { id: 3 }, ...run } } } });

  it("wakes when the checks or the label workflow end, by the names those have", () => {
    expect(/^ {4}workflows: \[(.+)\]$/m.exec(code)?.[1]).toBe(`"${nameOf(prYml)}", "${nameOf(label)}"`);
    expect(code).toMatch(/^ {4}types: \[completed\]$/m);
  });

  it("the job with the key can write nothing, and the jobs that write hold no key", () => {
    expect(Object.keys(review)).toEqual(["decide", "review", "finish"]);
    expect(scalars(text, "jobs", "decide", "permissions")).toEqual({ contents: "read", actions: "read", "pull-requests": "write", statuses: "write" });
    expect(scalars(text, "jobs", "review", "permissions")).toEqual({ contents: "read", "pull-requests": "read" });
    expect(scalars(text, "jobs", "finish", "permissions")).toEqual({ contents: "read", "pull-requests": "write", statuses: "write" });
    for (const name of ["decide", "finish"]) expect(review[name].lines.join("\n"), name).not.toContain("secrets.");
    const holding = review.review.steps.filter((s) => s.includes("secrets."));
    expect(holding).toHaveLength(1);
    expect(holding[0]).toContain("name: Call the model");
    // Nor does the step with the key hold the job's token.
    expect(holding[0]).not.toMatch(/github\.token|GH_TOKEN|(?<!COPILOT_)GITHUB_TOKEN/);
    expect(code.match(/secrets\.\w+/g)?.sort()).toEqual(["secrets.COPILOT_GITHUB_TOKEN", "secrets.GEMINI_API_KEY"]);
  });

  it("checks out only the default branch, and only `git fetch` in the script ever names the head", () => {
    const refs = [...code.matchAll(/^ {10}ref: (.+)$/gm)].map((m) => m[1]);
    expect(code.match(/uses: actions\/checkout@/g)).toHaveLength(refs.length);
    expect(refs).toEqual(["${{ github.event.repository.default_branch }}", "${{ needs.decide.outputs.base }}", "${{ needs.decide.outputs.base }}"]);
    expect(code).not.toMatch(/head_sha|git (checkout|switch|worktree|reset|merge|pull|apply)|gh pr checkout|refs\/pull/);
  });

  it("installs no package, restores no cache, and reads no artifact of another run", () => {
    expect(code).not.toMatch(/\bnpm\b|\bnpx\b|ci-install|actions\/cache|^ +cache:|cache-dependency-path|run-id:|github-token:|uses: \.\//m);
    expect(code.match(/uses: actions\/setup-node@/g)).toHaveLength(3);
    expect(code.match(/package-manager-cache: false/g)).toHaveLength(3);
    expect(code.match(/uses: (\S+)@/g)?.map((u) => u.slice(6, -1)).filter((u) => !/^actions\/(checkout|setup-node|upload-artifact|download-artifact)$/.test(u))).toEqual([]);
  });

  it("puts no expression into a `run:`, and nothing the pull request wrote into anything but the run's title and the concurrency group", () => {
    const runs = Object.values({ ...review, asked: jobs(label).asked }).flatMap((job) => job.steps).filter((s) => /run:/.test(s)).map((s) => s.slice(s.search(/run:/)));
    expect(runs).toHaveLength(6);
    expect(runs.filter((r) => r.includes("${{"))).toEqual([]);
    const [title, group, ...rest] = code.split("\n").filter((l) => /workflow_run\.(head_branch|display_title|head_commit|name)|head_repository|pull_request\.(title|body|head)/.test(l));
    expect(title).toMatch(/^run-name: "/);
    expect(group).toMatch(/^ {2}group: /);
    expect(rest).toEqual([]);
  });

  it("calls the scripts of the checkout and never names a model", () => {
    expect([...code.matchAll(/\bnode (\S+ ?\w*)/g)].map((m) => m[1].trim())).toEqual(["app/scripts/test-review-gate.ts decide", "app/scripts/test-review-gate.ts confirm", "app/scripts/test-review.ts", "app/scripts/test-review-gate.ts finish"]);
    expect(code).not.toContain("--model");
  });

  it("gives the steps that spend, decide and confirm, every limit", () => {
    for (const steps of [review.decide.steps.filter((s) => s.includes("test-review-gate.ts decide")), review.review.steps.filter((s) => s.includes("test-review-gate.ts confirm"))]) {
      expect(steps).toHaveLength(1);
      expect(steps[0]).toContain("TEST_REVIEW_DAILY: ${{ vars.TEST_REVIEW_DAILY }}\n");
      expect(steps[0]).toContain("TEST_REVIEW_MAX: ${{ vars.TEST_REVIEW_MAX }}\n");
    }
  });

  it("calls only after the claim is confirmed, and drops the 'nothing was called' file before the call", () => {
    const at = (marker: string) => review.review.steps.findIndex((s) => s.includes(marker));
    expect(at("test-review-gate.ts confirm")).toBeLessThan(at("The Copilot CLI"));
    expect(at("The Copilot CLI")).toBeLessThan(at("Call the model"));
    const call = review.review.steps[at("Call the model")];
    expect(call).toContain("if: steps.confirm.outputs.go == 'true'\n");
    expect(call.indexOf('rm -f "$RESULT"')).toBeGreaterThan(0);
    expect(call.indexOf('rm -f "$RESULT"')).toBeLessThan(call.indexOf("test-review.ts --base"));
    expect(review.review.needs).toEqual(["decide"]);
    expect(review.review.if).toBe("needs.decide.outputs.review == 'true'");
    expect(review.finish.if).toBe("${{ always() && needs.decide.outputs.review == 'true' }}");
  });

  it("installs the Copilot CLI by version and checksum, only for that provider", () => {
    const step = review.review.steps.find((s) => s.includes("name: The Copilot CLI")) ?? "";
    expect(step).toContain("if: steps.confirm.outputs.go == 'true' && vars.TEST_REVIEW_PROVIDER == 'copilot'");
    expect(step).toMatch(/^ {10}VERSION: v\d+\.\d+\.\d+$/m);
    expect(step).toMatch(/^ {10}SHA256: [0-9a-f]{64}$/m);
    expect(step.indexOf("sha256sum --check --strict")).toBeGreaterThan(0);
    expect(step.indexOf("sha256sum --check --strict")).toBeLessThan(step.indexOf("tar -xzf"));
  });

  it("runs one at a time for a pull request, and a run with nothing to do cannot take a waiting one's place", () => {
    const { group, "cancel-in-progress": cancel } = scalars(text, "concurrency");
    expect(cancel).toBe("false");
    const groupOf = (run: Record<string, unknown>) => evaluate(group.slice(4, -3), woken(run));
    expect(groupOf({})).toBe("test-review-3-topic");
    expect(groupOf({ conclusion: "failure" })).toBe("test-review-3-topic");
    expect(groupOf({ head_repository: { id: 4 } })).toBe("test-review-4-topic");
    for (const idle of [{ conclusion: "skipped" }, { conclusion: "action_required" }, { event: "push" }]) {
      expect(groupOf(idle)).toBe("test-review-idle-5");
      expect(evaluate(review.decide.if, woken(idle))).toBe(false);
    }
    for (const conclusion of ["success", "failure", "cancelled"]) expect(evaluate(review.decide.if, woken({ conclusion })), conclusion).toBe(true);
  });

  it("the label's workflow holds nothing: no permission, no secret, no checkout, and it runs for the two labels alone", () => {
    const { asked } = jobs(label);
    expect(asked.lines).toContain("    permissions: {}");
    expect(asked.steps).toHaveLength(1);
    expect(label.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n")).not.toMatch(/uses:|secrets\.|token/);
    const runs = (name: string) => evaluate(asked.if, { github: { event: { label: { name } } } });
    expect(["test-review", "test-review-waived", "fix"].map(runs)).toEqual([true, true, false]);
  });

  it("every job has a time limit", () => {
    for (const [name, job] of Object.entries({ ...review, asked: jobs(label).asked })) expect(job.lines.some((l) => /^ {4}timeout-minutes: \d+$/.test(l)), name).toBe(true);
  });
});

describe("the nightly mutation run (roadmap V.7)", () => {
  const { mutate, report } = mutationJobs;
  const step = (marker: string) => mutate.steps.find((s) => s.includes(marker)) ?? "";

  it("runs by schedule where NIGHTLY_BROWSER_TESTS is on and by hand, never on a push or pull request", () => {
    expect(mutationYml).toMatch(/^ {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"\n {2}workflow_dispatch:/m);
    expect(mutationYml).not.toMatch(/^\s+(push|pull_request|pull_request_target):/m);
    expect(mutate.if).toBe("github.event_name != 'schedule' || vars.NIGHTLY_BROWSER_TESTS == 'true'");
    // Nothing in the browser suite waits on it.
    expect(e2eYml).not.toContain("mutation");
  });

  it("the job that installs packages can only read; the one that writes the issue installs nothing", () => {
    expect(scalars(mutationYml, "permissions")).toEqual({ contents: "read" });
    expect(scalars(mutationYml, "jobs", "mutate", "permissions")).toEqual({ contents: "read", actions: "read" });
    expect(scalars(mutationYml, "jobs", "report", "permissions")).toEqual({ contents: "read", actions: "read", issues: "write" });
    expect(report.needs).toEqual(["mutate"]);
    expect(report.steps.join("\n")).not.toMatch(/npm |ci-install|cache:/);
    expect(mutationYml.match(/persist-credentials: false/g)).toHaveLength(2);
    expect(mutationYml.match(/actions\/checkout@/g)).toHaveLength(2);
    expect(mutationYml).not.toContain("secrets.");
  });

  it("has every commit to compare with, and a script time limit inside the job's", () => {
    expect(step("actions/checkout@")).toContain("fetch-depth: 0");
    expect(step("actions/checkout@")).toContain("filter: blob:none");
    expect(Number(/timeout-minutes: (\d+)/.exec(mutate.lines.join("\n"))?.[1])).toBeGreaterThan(STRYKER_MINUTES);
    for (const marker of ["ci-install.ts", "npm run content"]) expect(step(marker), marker).toContain("if: steps.select.outputs.due == 'true'");
    expect(step("mutation.ts run")).not.toContain("if:");
  });

  it("only a night that finished leaves the mark and the record; a result is kept from every run", () => {
    expect(step(`name: ${RECORD}`)).toContain("if: ${{ !cancelled() && env.NIGHTLY == 'true' && steps.mutate.outputs.record == 'true' }}");
    expect(step("mutation.ts run")).toContain("id: mutate");
    // The mark follows the upload: a mark with no record would lose the files left for later.
    expect(step(`name: ${DONE_STEP}`)).toContain("if: ${{ !cancelled() && steps.record.outcome == 'success' }}");
    expect(mutate.steps.indexOf(step(`name: ${DONE_STEP}`))).toBeGreaterThan(mutate.steps.indexOf(step(`name: ${RECORD}`)));
    expect(step("name: mutation-result")).toContain("!cancelled()");
  });

  it("tells the issue of a night that failed or was stopped by its timeout, and of one that had something to mutate", () => {
    const run = (result: string, due: string, event = "schedule", cancelled = false) =>
      evaluate(report.if.replace(/^\$\{\{ (.+) \}\}$/, "$1").replace("!cancelled()", String(!cancelled)), { github: { event_name: event }, inputs: { nightly: false }, needs: { mutate: { result, outputs: { due } } } });
    expect(run("failure", "")).toBe(true);
    expect(run("cancelled", "")).toBe(true);
    expect(run("success", "true")).toBe(true);
    expect(run("success", "false")).toBe(false);
    expect(run("success", "true", "workflow_dispatch")).toBe(false);
    expect(run("failure", "", "schedule", true)).toBe(false);
  });
});

describe("the names GitHub shows (CONTRIBUTING.md, \"Names\")", () => {
  const nameOf = (text: string) => /^name: "?(.+?)"?$/m.exec(text)?.[1] ?? "";
  const names = Object.fromEntries(Object.entries(ALL_YML).map(([file, text]) => [file, nameOf(text)]));

  it("each workflow has its own, in the list CONTRIBUTING.md gives", () => {
    const contributing = readFileSync(join(root, "..", "CONTRIBUTING.md"), "utf8");
    expect(new Set(Object.values(names)).size).toBe(Object.keys(names).length);
    for (const [file, name] of Object.entries(names)) expect(contributing, `CONTRIBUTING.md, "Names": add or update the row for ${file}`).toContain(`| ${name} | \`${file}\` |`);
  });

  it("the test review wakes on workflows that exist: GitHub matches them by name and says nothing when one is gone", () => {
    const wakes = JSON.parse(/^ {4}workflows: (\[.+\])$/m.exec(ALL_YML["test-review.yml"])?.[1] ?? "[]") as string[];
    expect(wakes).toEqual([names["pull-request.yml"], names["test-review-label.yml"]]);
  });

  it("no job's name holds a matrix value: a skipped job would show the expression", () => {
    for (const [file, text] of Object.entries(ALL_YML)) expect(text, file).not.toMatch(/^ {4}name: .*\$\{\{ ?matrix/m);
  });
});
