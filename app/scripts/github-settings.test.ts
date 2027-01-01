import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { apply, formatRows, isPlanRefusal, applyActions, applyShaPinning, applyLabels, compare, applyRepository, compareActions, compareLabels, compareRepository, type Gh, type Live, loadActions, loadFiles, loadLabels, loadRepository, readActions } from "./github-settings";

const want = loadFiles();
/** What GitHub returns once the files are applied: the same rules plus fields of its own. */
const applied = (): Live => ({
  ruleset: {
    ...structuredClone(want.ruleset),
    id: 7,
    rules: want.ruleset.rules.map((r) => (r.type === "pull_request" ? { ...r, parameters: { ...r.parameters, require_extra_approval_for_unattributed_changes: true } } : r.type === "required_status_checks" ? { ...r, parameters: { ...r.parameters, do_not_enforce_on_create: false } } : r)),
  },
  effectiveRules: want.ruleset.rules,
  environment: { can_admins_bypass: false, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true }, protection_rules: [{ type: "branch_policy" }, { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "REPO-OWNER" } }] }] },
  branchPolicies: ["main"],
  private: false,
  owner: "repo-owner",
});
const bad = (live: Live) => compare(want, live).filter((r) => !r.ok).map((r) => r.setting);

describe("the settings check", () => {
  it("passes when the live settings are the files, ignoring GitHub's extra fields", () => {
    expect(bad(applied())).toEqual([]);
  });

  it("requires Test review as well as PR gate, both set by GitHub Actions, and says so when only the gate is live (V.10)", () => {
    const live = applied();
    const gateOnly = (r: { type: string; parameters?: Record<string, unknown> }) => (r.type === "required_status_checks" ? { ...r, parameters: { ...r.parameters, required_status_checks: [{ context: "PR gate", integration_id: 15368 }] } } : r);
    live.effectiveRules = live.effectiveRules.map(gateOnly);
    const row = compare(want, live).filter((r) => !r.ok);
    expect(row.map((r) => r.setting)).toEqual(["in force on the branch: required checks"]);
    expect(row[0].wanted).toContain('{"context":"Test review","integration_id":15368}');
  });

  it("reports everything missing when nothing is set (the state on 2026-11-27)", () => {
    const none: Live = { ruleset: null, effectiveRules: [], environment: { deployment_branch_policy: null, protection_rules: [] }, branchPolicies: null, private: false, owner: "repo-owner" };
    expect(bad(none)).toEqual(["ruleset exists", "in force on the branch: rule types", "in force on the branch: required checks", "production deploys from", "production: administrators can bypass", "production reviewers", "production branch policies"]);
  });

  it.each([
    ["a bypass actor", (l: Live) => { l.ruleset!.bypass_actors = [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }]; }, "bypass actors (none)"],
    ["enforcement off", (l: Live) => { l.ruleset!.enforcement = "disabled"; }, "ruleset enforcement"],
    ["thread resolution off", (l: Live) => { for (const r of l.ruleset!.rules) if (r.type === "pull_request") r.parameters!.required_review_thread_resolution = false; }, "rule pull_request"],
    ["merge commits allowed", (l: Live) => { for (const r of l.ruleset!.rules) if (r.type === "pull_request") r.parameters!.allowed_merge_methods = ["merge", "squash"]; }, "rule pull_request"],
    ["a different required check", (l: Live) => { for (const r of l.ruleset!.rules) if (r.type === "required_status_checks") r.parameters!.required_status_checks = [{ context: "Verify", integration_id: 15368 }]; }, "rule required_status_checks"],
    ["an extra required check", (l: Live) => { for (const r of l.ruleset!.rules) if (r.type === "required_status_checks") r.parameters!.required_status_checks = [{ context: "PR gate", integration_id: 15368 }, { context: "x", integration_id: 1 }]; }, "rule required_status_checks"],
    ["an extra rule type", (l: Live) => { l.ruleset!.rules.push({ type: "required_linear_history" }); }, "rule types"],
    ["production open to any branch", (l: Live) => { l.environment!.deployment_branch_policy = null; }, "production deploys from"],
    ["administrators allowed to bypass the reviewer", (l: Live) => { l.environment!.can_admins_bypass = true; }, "production: administrators can bypass"],
    ["a second deploy branch", (l: Live) => { l.branchPolicies = ["main", "dev"]; }, "production branch policies"],
    ["no required reviewer on production", (l: Live) => { l.environment!.protection_rules = [{ type: "branch_policy" }]; }, "production reviewers"],
    ["another person as the required reviewer", (l: Live) => { l.environment!.protection_rules = [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "someone-else" } }] }]; }, "production reviewers"],
    ["an extra required reviewer", (l: Live) => { l.environment!.protection_rules!.push({ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "someone-else" } }] }); }, "production reviewers"],
  ])("refuses %s", (_what, mutate, setting) => {
    const live = applied();
    mutate(live);
    expect(bad(live)).toContain(setting);
  });
});

describe("a private repository cannot hold required reviewers (A.8)", () => {
  it("passes with none live, saying why, and still fails a wrong reviewer", () => {
    const live = applied();
    live.private = true;
    live.environment!.protection_rules = [{ type: "branch_policy" }];
    expect(bad(live)).toEqual([]);
    const row = compare(want, live).find((r) => r.setting === "production reviewers")!;
    expect(row.live).toContain("deferred until public");
    expect(row.deferred).toBe(true);
    const out = formatRows(compare(want, live));
    expect(out).toMatch(/^DEFERRED {2}production reviewers/m);
    expect(out).toContain("deferred until public");
    expect(out).not.toMatch(/^ok {6}\s+production reviewers/m);
    live.environment!.protection_rules = [{ type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "someone-else" } }] }];
    expect(bad(live)).toEqual(["production reviewers"]);
  });
  it("names the repository's owner in the file, so a fork needs no edit; a literal login is compared as it is", () => {
    expect(want.env.reviewers).toEqual([{ type: "User", login: "@owner" }]);
    const live = applied();
    expect(bad(live)).toEqual([]);
    expect(bad({ ...live, owner: "someone-else" })).toEqual(["production reviewers"]);
    expect(compare({ ...want, env: { ...want.env, reviewers: [{ type: "User", login: "someone-else" }] } }, live).filter((r) => !r.ok).map((r) => r.setting)).toEqual(["production reviewers"]);
  });
});

describe("applying the settings", () => {
  const record = (existing: { rulesets: unknown[]; policies: unknown[] }, opts: { refuseReviewers?: boolean | string; isPrivate?: boolean; ownerType?: string } = {}) => {
    const calls: string[] = [];
    const bodies: unknown[] = [];
    const run: Gh = (args, body) => {
      const [, a, b] = args;
      calls.push(a === "-X" ? `${b} ${args[3]}` : `GET ${a}`);
      if (a === "-X") {
        bodies.push(body);
        if (opts.refuseReviewers && args[3].endsWith("/environments/production") && (body as { reviewers?: unknown }).reviewers) throw Object.assign(new Error("gh"), { stderr: typeof opts.refuseReviewers === "string" ? opts.refuseReviewers : "gh: Your billing plan does not support the required reviewers protection rule. (HTTP 422)" });
        return "{}";
      }
      if (a.endsWith("/rulesets")) return JSON.stringify(existing.rulesets);
      if (a.startsWith("users/")) return JSON.stringify({ id: a === "users/repo-owner" ? 4242 : 77 });
      if (a === "repos/o/r") return JSON.stringify({ private: opts.isPrivate === true, owner: { login: "repo-owner", type: opts.ownerType ?? "User" } });
      return JSON.stringify({ branch_policies: existing.policies });
    };
    return { calls, bodies, run };
  };

  it("sends the owner's numeric id for @owner, and another login's id for a literal login", () => {
    const { calls, bodies, run } = record({ rulesets: [], policies: [] });
    apply(run, "o/r", want);
    expect(calls).toContain("GET users/repo-owner");
    expect(bodies).toContainEqual({ deployment_branch_policy: want.env.deployment_branch_policy, can_admins_bypass: false, reviewers: [{ type: "User", id: 4242 }] });
    const other = record({ rulesets: [], policies: [] });
    apply(other.run, "o/r", { ...want, env: { ...want.env, reviewers: [{ type: "User", login: "someone-else" }] } });
    expect(other.bodies).toContainEqual({ deployment_branch_policy: want.env.deployment_branch_policy, can_admins_bypass: false, reviewers: [{ type: "User", id: 77 }] });
  });

  it("on a private repository that refuses reviewers, still sets the branch policy and says to apply again once public", () => {
    const { bodies, run } = record({ rulesets: [], policies: [] }, { refuseReviewers: true, isPrivate: true });
    const done = apply(run, "o/r", want);
    expect(bodies).toContainEqual({ deployment_branch_policy: want.env.deployment_branch_policy, can_admins_bypass: false });
    expect(done.join("\n")).toContain("run --apply again right after making it public");
    expect(done).toContain("added branch policy main");
  });

  it("does not hide a refusal on a public repository", () => {
    const { run } = record({ rulesets: [], policies: [] }, { refuseReviewers: true, isPrivate: false });
    expect(() => apply(run, "o/r", want)).toThrow();
  });

  it("rethrows any other failure on a private repository (a 502 is not the plan restriction)", () => {
    const { bodies, run } = record({ rulesets: [], policies: [] }, { refuseReviewers: "HTTP 502 Bad Gateway", isPrivate: true });
    expect(() => apply(run, "o/r", want)).toThrow();
    expect(bodies.filter((b) => (b as { reviewers?: unknown }).reviewers === undefined && (b as { deployment_branch_policy?: unknown }).deployment_branch_policy)).toEqual([]);
    expect(isPlanRefusal({ stderr: "HTTP 403 upgrade your plan" })).toBe(true);
    expect(isPlanRefusal({ stderr: "HTTP 502" })).toBe(false);
    expect(isPlanRefusal({ stderr: "HTTP 422 Validation Failed: reviewer id invalid" })).toBe(false);
  });

  it("fails on an organisation-owned repository when the file says @owner, naming what to do", () => {
    const { run } = record({ rulesets: [], policies: [] }, { ownerType: "Organization" });
    expect(() => apply(run, "o/r", want)).toThrow(/organisation "repo-owner".*individual/);
    const named = { ...want, env: { ...want.env, reviewers: [{ type: "User" as const, login: "someone-else" }] } };
    expect(() => apply(record({ rulesets: [], policies: [] }, { ownerType: "Organization" }).run, "o/r", named)).not.toThrow();
  });

  it("refuses a login GitHub does not know", () => {
    const { run } = record({ rulesets: [], policies: [] });
    const unknown: Gh = (args, body) => {
      if (args[1].startsWith("users/")) throw Object.assign(new Error("gh"), { stderr: "HTTP 404" });
      return run(args, body);
    };
    expect(() => apply(unknown, "o/r", want)).toThrow(/no user "repo-owner"/);
  });

  it("creates the ruleset and the branch policy when nothing exists", () => {
    const { calls, run } = record({ rulesets: [], policies: [] });
    apply(run, "o/r", want);
    expect(calls).toContain("POST repos/o/r/rulesets");
    expect(calls).toContain("PUT repos/o/r/environments/production");
    expect(calls).toContain("POST repos/o/r/environments/production/deployment-branch-policies");
  });

  it("updates the ruleset by name and removes other branch policies", () => {
    const { calls, run } = record({ rulesets: [{ id: 9, name: want.ruleset.name }], policies: [{ id: 1, name: "dev" }, { id: 2, name: "main" }] });
    apply(run, "o/r", want);
    expect(calls).toContain("PUT repos/o/r/rulesets/9");
    expect(calls).toContain("DELETE repos/o/r/environments/production/deployment-branch-policies/1");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
});

describe("outside contributors' workflow runs need approval (O.18)", () => {
  const actions = loadActions();
  const POLICY = "repos/o/r/actions/permissions/fork-pr-contributor-approval";
  it("declares approval for every outside contributor, the setting the local runners need on a public repository", () => {
    expect(actions.fork_pr_contributor_approval).toBe("all_external_contributors");
    expect(readFileSync(join(import.meta.dirname, "ci-local.ts"), "utf8")).toContain(`const ALL_OUTSIDE = "${actions.fork_pr_contributor_approval}";`);
  });
  it("passes on a public repository only with that policy; a private one without an answer passes, saying why", () => {
    const ok = (live: { private: boolean; approval: string | null }) => compareActions(actions, { ...live, shaPinning: true })[0].ok;
    expect(ok({ private: false, approval: "all_external_contributors" })).toBe(true);
    for (const approval of ["first_time_contributors", "first_time_contributors_new_to_github", null]) expect(ok({ private: false, approval }), `${approval}`).toBe(false);
    expect(ok({ private: true, approval: null })).toBe(true);
    expect(ok({ private: true, approval: "first_time_contributors" })).toBe(false);
    expect(compareActions(actions, { private: true, approval: null, shaPinning: true })[0].live).toContain("private repository");
  });
  it("reads the policy, and on a private repository takes GitHub's refusal for no answer", () => {
    const answer = (isPrivate: boolean, policy: string | "error"): Gh => (args) => {
      if (args[1] === POLICY) {
        if (policy === "error") throw Object.assign(new Error("gh"), { stderr: "HTTP 422" });
        return JSON.stringify({ approval_policy: policy });
      }
      return JSON.stringify({ private: isPrivate });
    };
    expect(readActions(answer(false, "first_time_contributors"), "o/r")).toEqual({ private: false, approval: "first_time_contributors", shaPinning: false });
    expect(readActions(answer(true, "error"), "o/r")).toEqual({ private: true, approval: null, shaPinning: false });
    expect(() => readActions(answer(false, "error"), "o/r")).toThrow();
  });
  it("sets it with a PUT, and reports instead of failing when a private repository refuses", () => {
    const calls: string[] = [];
    const run = (refuse: boolean, isPrivate: boolean): Gh => (args, body) => {
      calls.push(`${args.slice(1, 4).join(" ")} ${JSON.stringify(body ?? null)}`);
      if (args[2] === "PUT" && refuse) throw new Error("HTTP 422");
      if (args[1] === POLICY) throw Object.assign(new Error("gh"), { stderr: "HTTP 422" });
      return JSON.stringify({ private: isPrivate });
    };
    expect(applyActions(run(false, false), "o/r", actions)).toEqual(["set fork pull request approval to all_external_contributors"]);
    expect(calls[0]).toBe(`-X PUT ${POLICY} {"approval_policy":"all_external_contributors"}`);
    expect(applyActions(run(true, true), "o/r", actions)[0]).toContain("run --apply again right after making it public");
    expect(() => applyActions(run(true, false), "o/r", actions)).toThrow();
  });
});

describe("actions must be pinned to a full commit SHA (H.14a)", () => {
  const actions = loadActions();
  const PERMISSIONS = "repos/o/r/actions/permissions";
  const github = (live: Record<string, unknown>) => {
    const puts: unknown[] = [];
    const run: Gh = (args, body) => {
      if (args[2] === "PUT") puts.push([args[3], body]);
      if (args[1] === PERMISSIONS) return JSON.stringify(live);
      return JSON.stringify({ private: false, approval_policy: "all_external_contributors" });
    };
    return { puts, run };
  };
  it("is declared, and the check fails on a repository without it", () => {
    expect(actions.sha_pinning_required).toBe(true);
    const row = (live: Record<string, unknown>) => compareActions(actions, readActions(github(live).run, "o/r"))[1].ok;
    expect(row({ enabled: true, sha_pinning_required: true })).toBe(true);
    expect(row({ enabled: true, sha_pinning_required: false })).toBe(false);
    expect(row({ enabled: true })).toBe(false);
  });
  it("is set without changing which actions are allowed, and not written again when it is on", () => {
    const off = github({ enabled: true, allowed_actions: "selected", sha_pinning_required: false });
    expect(applyShaPinning(off.run, "o/r", actions)).toHaveLength(1);
    expect(off.puts).toEqual([[PERMISSIONS, { enabled: true, allowed_actions: "selected", sha_pinning_required: true }]]);
    const on = github({ enabled: true, allowed_actions: "all", sha_pinning_required: true });
    expect(applyShaPinning(on.run, "o/r", actions)).toEqual([]);
    expect(on.puts).toEqual([]);
  });
});

describe("a pull request is squashed, with its title as the commit's (2027-01-01)", () => {
  const wanted = loadRepository();
  it("declares squash only, in this file and in the ruleset", () => {
    expect(wanted).toMatchObject({ allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false, squash_merge_commit_title: "PR_TITLE" });
    expect(want.ruleset.rules.find((r) => r.type === "pull_request")?.parameters?.allowed_merge_methods).toEqual(["squash"]);
  });
  it("names the setting that differs, sends only these settings, and nothing when they are live", () => {
    const sent: unknown[] = [];
    const github = (live: object): Gh => (args, body) => {
      if (args[1] === "-X") sent.push([args[2], args[3], body]);
      return JSON.stringify(live);
    };
    expect(compareRepository(wanted, { ...wanted, allow_merge_commit: true }).filter((r) => !r.ok).map((r) => r.setting)).toEqual(["repository allow_merge_commit"]);
    expect(applyRepository(github({ ...wanted, private: false }), "o/r", wanted)).toEqual([]);
    expect(sent).toEqual([]);
    expect(applyRepository(github({ ...wanted, allow_merge_commit: true }), "o/r", wanted)).toHaveLength(1);
    expect(sent).toEqual([["PATCH", "repos/o/r", wanted]]);
  });
});

describe("the labels: fix and feature (O.12), and the test review's two (V.10)", () => {
  const labels = loadLabels();
  it("declares exactly those, each description short enough for GitHub", () => {
    expect(labels.map((l) => l.name)).toEqual(["fix", "feature", "test-review", "test-review-waived"]);
    for (const l of labels) expect(l.description.length, l.name).toBeLessThanOrEqual(100);
  });
  it("reports a missing label and passes when live matches", () => {
    expect(compareLabels(labels, []).map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(compareLabels(labels, structuredClone(labels)).every((r) => r.ok)).toBe(true);
  });
  it("creates the missing label and updates a changed one, leaving a matching one alone", () => {
    const calls: string[] = [];
    const live = [{ ...labels[0], color: "ffffff" }];
    const run: Gh = (args) => {
      calls.push(args.slice(1, 4).join(" "));
      return JSON.stringify(live);
    };
    expect(applyLabels(run, "o/r", labels)).toEqual(["updated label fix", "created label feature", "created label test-review", "created label test-review-waived"]);
    expect(calls).toContain("-X PATCH repos/o/r/labels/fix");
    expect(calls).toContain("-X POST repos/o/r/labels");
  });
});

describe("the command line", () => {
  it.each([[["--apply", "--help"], 0], [["--apply", "-h"], 0], [["--apply", "--dry-run"], 2]])("%j never reaches GitHub", (args, exit) => {
    // A stand-in `gh` first on the PATH: it records that it was called, and calls nothing.
    const dir = mkdtempSync(join(tmpdir(), "github-settings-"));
    try {
      writeFileSync(join(dir, "gh"), `#!/bin/sh\necho called >> "${dir}/calls"\nexit 1\n`, { mode: 0o755 });
      const run = spawnSync(process.execPath, [join(import.meta.dirname, "github-settings.ts"), ...args], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
      expect(existsSync(join(dir, "calls"))).toBe(false);
      expect(run.status).toBe(exit);
      expect(run.stdout + run.stderr).toContain("Usage: github-settings.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
