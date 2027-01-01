/**
 * The GitHub settings this repository depends on, kept as files and checked against the live repository (H.5).
 *
 *   npm run github:check   read the live settings with `gh api` (GET only), compare with the files, exit 1 on a mismatch
 *   npm run github:apply   create or update the `main` ruleset, how a pull request is merged (.github/settings/repository.json, squash only), the `production` environment's branch policy and required reviewer (A.8), the
 *                          labels in .github/settings/labels.json (`fix` and `feature`, O.12; the test review's two, V.10) and the approval of
 *                          outside contributors' workflow runs in .github/settings/actions.json (O.18), with the rule in the same
 *                          file that a workflow may use an action only by its full commit SHA (H.14a)
 *
 * The files: .github/settings/main-ruleset.json and .github/settings/production-environment.json. `--check` also
 * reads `rules/branches/<default>` (what GitHub says applies to the branch now). The comparison is a subset match:
 * everything the file states must be live, and GitHub's own extra fields are ignored; the rule types and the
 * required checks must match exactly. Needs `gh` signed in with admin rights on the repository. `--repo owner/name`
 * overrides the repository the current directory belongs to.
 *
 * The ruleset requires two statuses, `PR gate` and `Test review` (V.10). A required status that nothing sets blocks every merge:
 * apply it only once .github/workflows/test-review.yml is on the default branch and a pull request there has shown the status.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unknownFlag, wantsHelp } from "./cli-flags.ts";

type Json = Record<string, unknown>;
type Rule = { type: string; parameters?: Json };
export type Ruleset = { id?: number; name: string; target: string; enforcement: string; bypass_actors: unknown[]; conditions: { ref_name: { include: string[]; exclude?: string[] } }; rules: Rule[] };
export type EnvFile = {
  environment: string; deployment_branch_policy: { protected_branches: boolean; custom_branch_policies: boolean }; branch_policies: string[];
  /** Whether repository administrators may approve or skip the wait themselves; false, so the reviewer is the only way through. */
  can_admins_bypass: boolean;
  /** Who must approve a deploy, by GitHub login; "@owner" means the repository's owner (so a fork needs no edit). Apply looks up each id. */
  reviewers: { type: "User"; login: string }[];
};
/** What the check reads from GitHub. */
export type Live = {
  ruleset: Ruleset | null;
  /** `rules/branches/<default>`: the rules in force on the branch right now. */
  effectiveRules: Rule[];
  environment: { can_admins_bypass?: boolean; deployment_branch_policy: { protected_branches: boolean; custom_branch_policies: boolean } | null; protection_rules?: { type: string; reviewers?: { type: string; reviewer?: { login?: string } }[] }[] } | null;
  branchPolicies: string[] | null;
  /** Whether the repository is private: GitHub offers required reviewers there only on its Enterprise plan. */
  private: boolean;
  /** The login of the repository's owner, what "@owner" in the settings file means. */
  owner: string;
};
export type Row = { setting: string; wanted: string; live: string; ok: boolean; /** Passes for now but is not in force: shown as its own status, not as ok. */ deferred?: boolean };
/** Runs `gh` with arguments (and a JSON body on stdin when given); returns stdout. */
export type Gh = (args: string[], body?: unknown) => string;

const settingsDir = join(import.meta.dirname, "..", "..", ".github", "settings");
export const loadFiles = (): { ruleset: Ruleset; env: EnvFile } => ({
  ruleset: JSON.parse(readFileSync(join(settingsDir, "main-ruleset.json"), "utf8")),
  env: JSON.parse(readFileSync(join(settingsDir, "production-environment.json"), "utf8")),
});

export type LabelFile = { name: string; color: string; description: string };
export const loadLabels = (): LabelFile[] => JSON.parse(readFileSync(join(settingsDir, "labels.json"), "utf8"));

const show = (v: unknown): string => (v === undefined ? "(missing)" : JSON.stringify(v));
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Json).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, sortKeys(x)]));
  return v;
}
/** Every key the wanted object states is live with the same value (GitHub's extra keys are ignored). */
function subset(want: unknown, live: unknown): boolean {
  if (want && typeof want === "object" && !Array.isArray(want)) {
    if (!live || typeof live !== "object") return false;
    return Object.entries(want as Json).every(([k, v]) => subset(v, (live as Json)[k]));
  }
  return same(want, live);
}
const withoutChecks = (p: Json): Json => Object.fromEntries(Object.entries(p).filter(([k]) => k !== "required_status_checks"));
const checksOf = (r: Rule | undefined): unknown[] =>
  [...(((r?.parameters?.required_status_checks as { context: string; integration_id?: number }[]) ?? []).map((c) => ({ context: c.context, integration_id: c.integration_id })))].sort((a, b) => String(a.context).localeCompare(String(b.context)));

export function compare(want: { ruleset: Ruleset; env: EnvFile }, live: Live): Row[] {
  const rows: Row[] = [];
  const add = (setting: string, wanted: unknown, got: unknown, ok = same(wanted, got)) => rows.push({ setting, wanted: show(wanted), live: show(got), ok });
  const rs = live.ruleset;
  const w = want.ruleset;
  add("ruleset exists", w.name, rs?.name, rs !== null && rs.name === w.name);
  if (rs) {
    add("ruleset enforcement", w.enforcement, rs.enforcement);
    add("ruleset target", w.target, rs.target);
    add("bypass actors (none)", w.bypass_actors, rs.bypass_actors);
    add("branches covered", w.conditions.ref_name.include, rs.conditions?.ref_name?.include);
    add("branches excluded", w.conditions.ref_name.exclude ?? [], rs.conditions?.ref_name?.exclude ?? []);
    add("rule types", w.rules.map((r) => r.type).sort(), rs.rules.map((r) => r.type).sort());
    for (const rule of w.rules) {
      const got = rs.rules.find((r) => r.type === rule.type);
      if (rule.parameters) add(`rule ${rule.type}`, rule.parameters, got?.parameters, got !== undefined && subset(withoutChecks(rule.parameters), got.parameters) && (rule.type !== "required_status_checks" || same(checksOf(rule), checksOf(got))));
    }
  }
  const wantChecks = checksOf(w.rules.find((r) => r.type === "required_status_checks"));
  const inForce = live.effectiveRules.find((r) => r.type === "required_status_checks");
  add("in force on the branch: rule types", w.rules.map((r) => r.type).sort(), live.effectiveRules.map((r) => r.type).sort());
  add("in force on the branch: required checks", wantChecks, checksOf(inForce));
  const e = live.environment;
  add("production environment exists", want.env.environment, e ? want.env.environment : undefined, e !== null);
  if (e) {
    add("production deploys from", want.env.deployment_branch_policy, e.deployment_branch_policy);
    add("production: administrators can bypass", want.env.can_admins_bypass, e.can_admins_bypass);
    rows.push(reviewerRow(want.env.reviewers.map((r) => (r.login === OWNER ? live.owner : r.login)), liveReviewers(e.protection_rules), live.private));
    add("production branch policies", [...want.env.branch_policies].sort(), live.branchPolicies ? [...live.branchPolicies].sort() : undefined);
  }
  return rows;
}

/** In the settings file, a reviewer login that stands for the owner of the repository the script acts on. */
export const OWNER = "@owner";

const liveReviewers = (rules: NonNullable<Live["environment"]>["protection_rules"]): string[] =>
  (rules ?? []).filter((p) => p.type === "required_reviewers").flatMap((p) => (p.reviewers ?? []).map((r) => r.reviewer?.login ?? "(unknown)"));

/** The deploy's required reviewers (A.8). A private repository without Enterprise cannot hold them, so with none live it passes, saying so. */
function reviewerRow(wanted: string[], got: string[], isPrivate: boolean): Row {
  const norm = (l: string[]) => l.map((x) => x.toLowerCase()).sort();
  const ok = same(norm(wanted), norm(got)) || (isPrivate && got.length === 0);
  const shown = got.length === 0 && isPrivate ? "(deferred until public: GitHub offers required reviewers on a private repository only on Enterprise; run github:apply once public)" : show(got);
  return { setting: "production reviewers", wanted: show(wanted), live: shown, ok, deferred: ok && got.length === 0 && isPrivate && wanted.length > 0 };
}

export const formatRows = (rows: Row[]): string => {
  const pad = (s: string, n: number) => s.slice(0, n).padEnd(n);
  const lines = rows.map((r) => `${r.deferred ? "DEFERRED" : r.ok ? "ok      " : "MISMATCH"}  ${pad(r.setting, 40)}  wanted ${r.wanted}${r.ok && !r.deferred ? "" : `\n          ${pad("", 40)}  live   ${r.live}`}`);
  return lines.join("\n");
};

const gh: Gh = (args, body) => execFileSync("gh", args, { input: body === undefined ? undefined : JSON.stringify(body), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
/** GET that answers null on a 404 (nothing set) and throws on anything else. */
function get(run: Gh, path: string): unknown {
  try {
    return JSON.parse(run(["api", path]));
  } catch (err) {
    if (/HTTP 404|Not Found/.test(String((err as { stderr?: string }).stderr ?? err))) return null;
    throw err;
  }
}

export function readLive(run: Gh, repo: string, name: string): Live {
  const list = (get(run, `repos/${repo}/rulesets`) as { id: number; name: string }[] | null) ?? [];
  const found = list.find((r) => r.name === name);
  const info = get(run, `repos/${repo}`) as { default_branch: string; private?: boolean; owner?: { login?: string } };
  const branch = info.default_branch;
  const policies = get(run, `repos/${repo}/environments/production/deployment-branch-policies`) as { branch_policies: { name: string }[] } | null;
  return {
    ruleset: found ? (get(run, `repos/${repo}/rulesets/${found.id}`) as Ruleset) : null,
    effectiveRules: (get(run, `repos/${repo}/rules/branches/${branch}`) as Rule[] | null) ?? [],
    environment: get(run, `repos/${repo}/environments/production`) as Live["environment"],
    branchPolicies: policies ? policies.branch_policies.map((p) => p.name) : null,
    private: info.private === true,
    owner: info.owner?.login ?? "",
  };
}

/** The numeric id GitHub's environment API wants for a login. */
function userId(run: Gh, login: string): number {
  const id = (get(run, `users/${login}`) as { id?: number } | null)?.id;
  if (typeof id !== "number") throw new Error(`GitHub has no user "${login}" (the reviewers in .github/settings/production-environment.json)`);
  return id;
}

/** GitHub's refusal of required reviewers on a plan that lacks them: HTTP 422 or 403 whose message names the plan or the reviewers rule. Anything else (a 502, a bad id) is not it. */
export function isPlanRefusal(err: unknown): boolean {
  const text = String((err as { stderr?: string }).stderr ?? "") + String((err as Error)?.message ?? "");
  return /HTTP (422|403)/.test(text) && /billing plan|required reviewers|upgrade|plan/i.test(text);
}

/** Creates or updates the ruleset by name, then sets the environment's deployment branch policy and required reviewers. */
export function apply(run: Gh, repo: string, want: { ruleset: Ruleset; env: EnvFile }): string[] {
  const done: string[] = [];
  const list = (get(run, `repos/${repo}/rulesets`) as { id: number; name: string }[] | null) ?? [];
  const found = list.find((r) => r.name === want.ruleset.name);
  const body = want.ruleset;
  if (found) {
    run(["api", "-X", "PUT", `repos/${repo}/rulesets/${found.id}`, "--input", "-"], body);
    done.push(`updated ruleset ${found.id}`);
  } else {
    run(["api", "-X", "POST", `repos/${repo}/rulesets`, "--input", "-"], body);
    done.push("created ruleset");
  }
  const envPath = `repos/${repo}/environments/${want.env.environment}`;
  // Reviewers are left out when there are none: on a private repository on GitHub Pro, sending even an empty `reviewers`
  // list is refused (422, "the billing plan supports the required reviewers protection rule"). With reviewers, a refusal
  // on a private repository is reported and the branch policy still goes through; run apply again once public (A.8).
  const policy = { deployment_branch_policy: want.env.deployment_branch_policy, can_admins_bypass: want.env.can_admins_bypass };
  const owner = () => {
    const o = (get(run, `repos/${repo}`) as { owner: { login: string; type?: string } }).owner;
    if (o.type === "Organization") throw new Error(`${repo} belongs to the organisation "${o.login}", which cannot be a reviewer: name an individual's GitHub login instead of "${OWNER}" in .github/settings/production-environment.json`);
    return o.login;
  };
  const logins = want.env.reviewers.map((r) => (r.login === OWNER ? owner() : r.login));
  const reviewers = want.env.reviewers.map((r, i) => ({ type: r.type, id: userId(run, logins[i]) }));
  try {
    run(["api", "-X", "PUT", envPath, "--input", "-"], { ...policy, ...(reviewers.length ? { reviewers } : {}) });
    done.push(reviewers.length ? `set the deployment branch policy to custom and the required reviewer(s) to ${logins.join(", ")}` : "set the deployment branch policy to custom");
  } catch (err) {
    if (!reviewers.length || !isPlanRefusal(err) || (get(run, `repos/${repo}`) as { private?: boolean }).private !== true) throw err;
    run(["api", "-X", "PUT", envPath, "--input", "-"], policy);
    done.push("set the deployment branch policy to custom");
    done.push("production required reviewer: GitHub refused it while the repository is private (Enterprise only); run --apply again right after making it public");
  }
  const have = (get(run, `${envPath}/deployment-branch-policies`) as { branch_policies: { id: number; name: string }[] } | null)?.branch_policies ?? [];
  for (const p of have.filter((p) => !want.env.branch_policies.includes(p.name))) {
    run(["api", "-X", "DELETE", `${envPath}/deployment-branch-policies/${p.id}`]);
    done.push(`removed branch policy ${p.name}`);
  }
  for (const name of want.env.branch_policies.filter((n) => !have.some((p) => p.name === n))) {
    run(["api", "-X", "POST", `${envPath}/deployment-branch-policies`, "--input", "-"], { name, type: "branch" });
    done.push(`added branch policy ${name}`);
  }
  return done;
}

/** The labels the pull request check needs (O.12): one row each, ok when the live label has the file's colour and description. */
export function compareLabels(wanted: LabelFile[], live: LabelFile[]): Row[] {
  return wanted.map((w) => {
    const got = live.find((l) => l.name.toLowerCase() === w.name.toLowerCase());
    const ok = got !== undefined && got.name === w.name && got.color.toLowerCase() === w.color.toLowerCase() && (got.description ?? "") === w.description;
    return { setting: `label ${w.name}`, wanted: show(w), live: show(got), ok };
  });
}

export const readLabels = (run: Gh, repo: string): LabelFile[] => (get(run, `repos/${repo}/labels?per_page=100`) as LabelFile[] | null) ?? [];

/** Creates each missing label and updates one whose colour or description differs. */
export function applyLabels(run: Gh, repo: string, wanted: LabelFile[]): string[] {
  const live = readLabels(run, repo);
  const done: string[] = [];
  for (const w of wanted) {
    const got = live.find((l) => l.name.toLowerCase() === w.name.toLowerCase());
    if (!got) {
      run(["api", "-X", "POST", `repos/${repo}/labels`, "--input", "-"], w);
      done.push(`created label ${w.name}`);
    } else if (!compareLabels([w], [got])[0].ok) {
      run(["api", "-X", "PATCH", `repos/${repo}/labels/${encodeURIComponent(got.name)}`, "--input", "-"], { new_name: w.name, color: w.color, description: w.description });
      done.push(`updated label ${w.name}`);
    }
  }
  return done;
}

/**
 * Actions settings (.github/settings/actions.json, roadmap O.18): GitHub holds every outside contributor's workflow run
 * on a pull request until a maintainer approves it (Settings → Actions → General → "Approval for running fork pull
 * request workflows from contributors"). On a public repository the local runners serve jobs only with this set
 * (app/scripts/ci-local.ts). GitHub applies the policy to public repositories: on a private one, where only collaborators
 * open pull requests, the endpoint may answer with an error, and the check then reports ok, saying so.
 *
 * `sha_pinning_required` (H.14a): GitHub refuses to run a workflow whose actions are not pinned to a full commit SHA. It is a
 * setting of the repository, so a new repository starts without it.
 */
export type ActionsFile = { fork_pr_contributor_approval: string; sha_pinning_required: boolean };
export type LiveActions = { private: boolean; approval: string | null; shaPinning: boolean };
export const loadActions = (): ActionsFile => JSON.parse(readFileSync(join(settingsDir, "actions.json"), "utf8"));
const permissionsPath = (repo: string) => `repos/${repo}/actions/permissions`;
const approvalPath = (repo: string) => `repos/${repo}/actions/permissions/fork-pr-contributor-approval`;

export function readActions(run: Gh, repo: string): LiveActions {
  const isPrivate = (get(run, `repos/${repo}`) as { private: boolean }).private === true;
  let approval: string | null = null;
  try {
    approval = (get(run, approvalPath(repo)) as { approval_policy?: string } | null)?.approval_policy ?? null;
  } catch (err) {
    if (!isPrivate) throw err;
  }
  const shaPinning = (get(run, permissionsPath(repo)) as { sha_pinning_required?: boolean } | null)?.sha_pinning_required === true;
  return { private: isPrivate, approval, shaPinning };
}

export function compareActions(want: ActionsFile, live: LiveActions): Row[] {
  const wanted = want.fork_pr_contributor_approval;
  const ok = live.approval === wanted || (live.private && live.approval === null);
  const shown = live.approval === null && live.private ? "(private repository: only collaborators open pull requests)" : show(live.approval ?? undefined);
  return [
    { setting: "fork pull request workflows need approval", wanted: show(wanted), live: shown, ok },
    { setting: "actions must be pinned to a full commit SHA", wanted: show(want.sha_pinning_required), live: show(live.shaPinning), ok: live.shaPinning === want.sha_pinning_required },
  ];
}

/** Sets the approval policy. A private repository may refuse it; that is reported, not thrown: run apply again once public. */
export function applyActions(run: Gh, repo: string, want: ActionsFile): string[] {
  try {
    run(["api", "-X", "PUT", approvalPath(repo), "--input", "-"], { approval_policy: want.fork_pr_contributor_approval });
    return [`set fork pull request approval to ${want.fork_pr_contributor_approval}`];
  } catch (err) {
    if (!readActions(run, repo).private) throw err;
    return ["fork pull request approval: GitHub refused it while the repository is private; run --apply again right after making it public"];
  }
}

/** Sets the pinning rule. The PUT replaces the whole permissions object, so what is live now (which actions are allowed) is sent back with it. */
export function applyShaPinning(run: Gh, repo: string, want: ActionsFile): string[] {
  const live = get(run, permissionsPath(repo)) as { enabled: boolean; allowed_actions?: string; sha_pinning_required?: boolean } | null;
  if (!live) throw new Error(`GitHub does not show ${permissionsPath(repo)}: sign in with \`gh\` as an administrator of ${repo}.`);
  if (live.sha_pinning_required === want.sha_pinning_required) return [];
  run(["api", "-X", "PUT", permissionsPath(repo), "--input", "-"], { enabled: live.enabled, ...(live.allowed_actions ? { allowed_actions: live.allowed_actions } : {}), sha_pinning_required: want.sha_pinning_required });
  return [`set "actions must be pinned to a full commit SHA" to ${want.sha_pinning_required}`];
}

/** How a pull request is merged (.github/settings/repository.json, decided 2027-01-01): squashed, with its title as the commit's. The ruleset allows only that too. */
export type RepositoryFile = Record<string, boolean | string>;
export const loadRepository = (): RepositoryFile => JSON.parse(readFileSync(join(settingsDir, "repository.json"), "utf8"));
export const readRepository = (run: Gh, repo: string): Json => (get(run, `repos/${repo}`) as Json | null) ?? {};
export const compareRepository = (want: RepositoryFile, live: Json): Row[] =>
  Object.entries(want).map(([key, value]) => ({ setting: `repository ${key}`, wanted: show(value), live: show(live[key]), ok: live[key] === value }));
/** One PATCH with only these settings, and none when they are already live. */
export function applyRepository(run: Gh, repo: string, want: RepositoryFile): string[] {
  if (compareRepository(want, readRepository(run, repo)).every((r) => r.ok)) return [];
  run(["api", "-X", "PATCH", `repos/${repo}`, "--input", "-"], want);
  return ["set pull requests to squash merging only, with the pull request's title"];
}

const USAGE = "Usage: github-settings.ts --check | --apply [--repo owner/name]";

function main(argv: string[]): number {
  // `npm run github:apply -- --help` holds `--apply` too, and once applied the settings (2026-12-30).
  if (wantsHelp(argv)) {
    console.log(USAGE);
    return 0;
  }
  const bad = unknownFlag(argv, { value: ["repo"], bare: ["check", "apply"] });
  if (bad) {
    console.error(`Unknown flag ${bad}. ${USAGE}`);
    return 2;
  }
  const mode = argv.includes("--apply") ? "apply" : argv.includes("--check") ? "check" : "";
  if (!mode) {
    console.error(USAGE);
    return 2;
  }
  const at = argv.indexOf("--repo");
  const repo = at >= 0 ? argv[at + 1] : gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]).trim();
  const want = loadFiles();
  if (mode === "apply") {
    for (const line of apply(gh, repo, want)) console.log(line);
    for (const line of applyRepository(gh, repo, loadRepository())) console.log(line);
    for (const line of applyLabels(gh, repo, loadLabels())) console.log(line);
    for (const line of applyActions(gh, repo, loadActions())) console.log(line);
    for (const line of applyShaPinning(gh, repo, loadActions())) console.log(line);
  }
  const rows = [...compare(want, readLive(gh, repo, want.ruleset.name)), ...compareRepository(loadRepository(), readRepository(gh, repo)), ...compareLabels(loadLabels(), readLabels(gh, repo)), ...compareActions(loadActions(), readActions(gh, repo))];
  console.log(formatRows(rows));
  const wrong = rows.filter((r) => !r.ok).length;
  const deferred = rows.filter((r) => r.deferred).length;
  console.log(wrong === 0 ? (deferred ? `\nAll settings match except ${deferred} deferred until the repository is public (run github:apply then).` : "\nAll settings match.") : `\n${wrong} setting(s) do not match the files in .github/settings/.`);
  return wrong === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop() ?? "\0")) process.exit(main(process.argv.slice(2)));
