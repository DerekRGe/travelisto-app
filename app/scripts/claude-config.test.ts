/**
 * H.13: the checks on what lives under .claude/ (hooks, settings, skills). A pull request that changes only these runs
 * the unit checks alone (pull-request.yml), and this file is the part of it that reads them. A failure says which file
 * and how to fix it.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type Answers, pendingFile, setAsideFile } from "./setup";
import { REPO_ROOT } from "./trip-neutral";

const CLAUDE = join(REPO_ROOT, ".claude");
const HOOKS = join(CLAUDE, "hooks");
const SKILLS = join(CLAUDE, "skills");
const hookFiles = readdirSync(HOOKS).filter((f) => f.endsWith(".sh"));
const skillDirs = readdirSync(SKILLS).filter((f) => statSync(join(SKILLS, f)).isDirectory());

describe("hooks", () => {
  it("there are hooks to check", () => {
    expect(hookFiles.length).toBeGreaterThan(0);
  });

  it.each(hookFiles)("%s is executable, starts with a shebang and parses (bash -n)", (file) => {
    const path = join(HOOKS, file);
    expect(statSync(path).mode & 0o111, `${file} is not executable: run chmod +x .claude/hooks/${file} and git add it`).not.toBe(0);
    expect(readFileSync(path, "utf8").startsWith("#!"), `${file} needs a #! line first`).toBe(true);
    const r = spawnSync("bash", ["-n", path], { encoding: "utf8" });
    expect(r.stderr, `bash -n ${file} found a syntax error`).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("agent-model.sh: an agent's model is chosen on purpose", () => {
  const run = (toolInput: Record<string, string>) => spawnSync(join(HOOKS, "agent-model.sh"), { input: JSON.stringify({ tool_name: "Agent", tool_input: toolInput }), encoding: "utf8" });

  it.each([
    ["a general agent with no model", { subagent_type: "general-purpose", prompt: "x" }, "names no model"],
    ["an agent with no type and no model", { prompt: "x" }, "names no model"],
    ["Opus without a reason", { subagent_type: "task-builder", model: "opus", prompt: "x" }, "without saying why"],
    ["Fable without a reason", { model: "fable", prompt: "x" }, "without saying why"],
  ])("refuses %s and says how to fix it", (_name, input, words) => {
    const r = run(input);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(words);
    expect(r.stderr).toContain("How to fix:");
  });

  it.each([
    ["the task-builder on its own model", { subagent_type: "task-builder", prompt: "x" }],
    ["a general agent on Sonnet", { subagent_type: "general-purpose", model: "sonnet", prompt: "x" }],
    ["Opus with its reason", { subagent_type: "task-builder", model: "opus", prompt: "Do the task.\nWhy Opus: it reshapes the trip shell." }],
    ["an agent type that brings its own model", { subagent_type: "Explore", prompt: "x" }],
    ["a fork, which always runs on the session's model", { subagent_type: "fork", model: "opus", prompt: "x" }],
  ])("allows %s", (_name, input) => {
    expect(run(input).status).toBe(0);
  });

  it("never blocks on input it cannot read", () => {
    expect(spawnSync(join(HOOKS, "agent-model.sh"), { input: "not json", encoding: "utf8" }).status).toBe(0);
  });

  it("is wired to the Agent tool, and the task-builder it points to exists with a model", () => {
    const settings = JSON.parse(readFileSync(join(CLAUDE, "settings.json"), "utf8")) as { hooks: { PreToolUse?: { matcher?: string; hooks: { command?: string }[] }[] } };
    expect(settings.hooks.PreToolUse?.some((g) => g.matcher === "Agent" && g.hooks.some((h) => h.command?.includes("agent-model.sh")))).toBe(true);
    const front = readFileSync(join(CLAUDE, "agents", "task-builder.md"), "utf8").match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(front).toMatch(/^name: task-builder$/m);
    expect(front, ".claude/agents/task-builder.md: model: must be sonnet, the hook's message says so").toMatch(/^model: sonnet$/m);
  });
});

describe("paid-review-guard.sh: a session does not start or waive a paid test review, or approve a deployment (V.12)", () => {
  const HOOK = join(HOOKS, "paid-review-guard.sh");
  const inputFor = (command: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command } });
  const run = (command: string, env?: NodeJS.ProcessEnv) => spawnSync(HOOK, { input: inputFor(command), encoding: "utf8", env });

  it.each([
    "gh pr edit 12 --add-label test-review",
    "gh pr edit 12 --add-label=test-review-waived",
    'gh pr edit 12 --add-label "fix,test-review"',
    "gh pr edit --add-label 'fix, test-review' 12",
    "gh pr edit 12 --add-label fix --add-label test-review",
    "gh issue edit 12 --add-label TEST-REVIEW",
    "gh pr create --label fix --label test-review --title t --body b",
    "gh pr create -l test-review",
    "gh pr create -ltest-review",
    "gh pr create -dl test-review",
    "gh pr create -l=fix,test-review-waived",
    "gh pr new --label=test-review",
    "gh issue create --title t -l test-review",
    "gh -R owner/name pr edit 12 --add-label test-review",
    "gh pr --repo owner/name edit 12 --add-label test-review",
    "cd app && gh pr edit 12 --add-label test-review",
    "git status; gh pr edit 12 --add-label test-review",
    "GH_REPO=owner/name gh pr edit 12 --add-label test-review",
    "env GH_PAGER=cat /opt/homebrew/bin/gh pr edit 12 --add-label test-review",
    "gh pr edit 12 \\\n  --add-label test-review",
    "echo 12 | xargs -I{} gh pr edit {} --add-label test-review",
    "if true; then gh pr edit 12 --add-label test-review; fi",
    'bash -c "gh pr edit 12 --add-label test-review"',
    "bash <<'EOF'\ngh pr edit 12 --add-label test-review\nEOF",
    'echo "$(gh pr edit 12 --add-label test-review)"',
    "cat <<EOF\n`gh pr edit 12 --add-label test-review`\nEOF",
    "cat <<EOF\n$(gh pr edit 12 --add-label test-review)\nEOF",
    "n=$((1<<4))\ngh pr edit 12 --add-label test-review",
    'LABEL=test-review; gh pr edit 12 --add-label "$LABEL"',
    "gh api repos/owner/name/issues/12/labels -f 'labels[]=test-review'",
    "gh api -X POST /repos/{owner}/{repo}/issues/12/labels -F labels[]=test-review-waived",
    "gh api repos/owner/name/pulls/12/labels --field=labels[]=test-review",
    "gh api --method PUT repos/owner/name/issues/12/labels -f labels[]=fix -f labels[]=test-review",
    "gh api -X PATCH repos/owner/name/issues/12 -f labels[]=test-review",
    "gh api repos/owner/name/issues/12/labels --input labels.json",
    'echo \'{"labels":["test-review"]}\' | gh api repos/owner/name/issues/12/labels --input -',
    `gh api graphql -f query='mutation { addLabelsToLabelable(input: {labelableId: "a", labelIds: ["b"]}) { clientMutationId } }'`,
    "gh api graphql --input - <<EOF\n{\"query\": \"mutation { approveDeployments(input: {}) { clientMutationId } }\"}\nEOF",
    `gh api graphql -f query='mutation { approveDeployments(input: {environmentIds: ["a"]}) { clientMutationId } }'`,
    "gh api repos/owner/name/actions/runs/5/pending_deployments -F 'environment_ids[]=1' -f state=approved -f comment=ok",
    "gh api -X POST repos/owner/name/actions/runs/5/pending_deployments --input approve.json",
  ])("refuses %j and says the maintainer does it", (command) => {
    const r = run(command);
    expect(r.status, `${command}\n${r.stderr}`).toBe(2);
    expect(r.stderr).toContain("Only the maintainer");
    expect(r.stderr).toContain("Labels, then test-review");
    expect(r.stderr).toContain("Review deployments");
    expect(r.stderr).toContain("How to fix");
  });

  it.each([
    "gh label list",
    "gh pr view 12 --json labels",
    "gh pr list --label test-review",
    "gh issue list -l test-review-waived",
    "gh pr edit 12 --remove-label test-review",
    "gh pr edit 12 --add-label fix --remove-label test-review",
    "gh pr create --label fix --title 'V.12 no test-review by hand' --body 'gh pr edit --add-label test-review is refused'",
    'gh pr create --label fix --body "$(cat <<\'EOF\'\nDo not run `gh pr edit 1 --add-label test-review` (it\'s refused).\nEOF\n)"',
    "gh pr comment 12 --body 'add the test-review label when ready'",
    "gh api repos/owner/name/issues/12/labels",
    "gh api -X GET repos/owner/name/issues/12/labels -f per_page=100",
    "gh api -X DELETE repos/owner/name/issues/12/labels/test-review",
    "gh api repos/owner/name/issues/12/labels -f 'labels[]=fix'",
    "gh api repos/owner/name/issues/12/comments -f body='put test-review on it'",
    "gh api repos/owner/name/actions/runs/5/pending_deployments",
    "gh api repos/owner/name/actions/runs/5/pending_deployments -f state=rejected -f comment=no -F 'environment_ids[]=1'",
    "gh api graphql -f query='query { repository(owner: \"o\", name: \"n\") { labels(first: 9) { nodes { name } } } }'",
    'git commit -m "refuse gh pr edit --add-label test-review; gh api pending_deployments"',
    "git commit -F - <<'EOF'\ngh pr edit 1 --add-label test-review\nEOF",
    "grep -rn 'gh pr edit --add-label test-review' .claude",
    "echo done # gh pr edit 1 --add-label test-review",
  ])("allows %j", (command) => {
    const r = run(command);
    expect(r.status, `${command}\n${r.stderr}`).toBe(0);
    expect(r.stderr).toBe("");
  });

  // A guard: without python3 it reads crudely and refuses what it cannot tell apart, and still passes everything else.
  describe("with no python3", () => {
    const bin = mkdtempSync(join(tmpdir(), "no-python-"));
    afterAll(() => rmSync(bin, { recursive: true, force: true }));
    for (const tool of ["bash", "cat", "dirname"]) symlinkSync(join("/bin", tool === "dirname" ? "../usr/bin/dirname" : tool), join(bin, tool));
    const env = { PATH: bin };

    it("refuses a gh call that names the review", () => {
      const r = run("gh pr edit 12 --add-label test-review", env);
      expect(r.status, r.stderr).toBe(2);
      expect(r.stderr).toContain("python3 missing");
    });

    it.each(["gh pr view 12", "git commit -m 'the test-review label'", "npm run test-review"])("passes %j quietly", (command) => {
      const r = run(command, env);
      expect(r.status).toBe(0);
      expect(r.stderr).toBe("");
    });
  });

  it("is wired to the Bash tool", () => {
    const settings = JSON.parse(readFileSync(join(CLAUDE, "settings.json"), "utf8")) as { hooks: { PreToolUse?: { matcher?: string; hooks: { command?: string }[] }[] } };
    expect(settings.hooks.PreToolUse?.some((g) => g.matcher === "Bash" && g.hooks.some((h) => h.command?.includes("paid-review-guard.sh")))).toBe(true);
  });
});

describe("settings.json", () => {
  const settings = JSON.parse(readFileSync(join(CLAUDE, "settings.json"), "utf8")) as { hooks?: Record<string, { hooks: { type: string; command?: string }[] }[]> };

  it("every hook command names a script that exists under .claude/hooks", () => {
    const commands = Object.values(settings.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => g.hooks.filter((h) => h.type === "command").map((h) => h.command ?? "")));
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      const m = command.match(/\.claude\/hooks\/([\w.-]+\.sh)/);
      expect(m, `hook command "${command}" must run a script from .claude/hooks`).not.toBeNull();
      expect(existsSync(join(HOOKS, m?.[1] ?? "")), `settings.json runs ${m?.[1]}, which is not in .claude/hooks`).toBe(true);
    }
  });

  // A.6 (SEC-04): app/.triage.env holds TRIAGE_TOKEN, which works for every trip. The trip skills read booking emails, captions and
  // typed ideas, so a coding agent must not read that file, or fetch a page, without asking.
  const permissions = (JSON.parse(readFileSync(join(CLAUDE, "settings.json"), "utf8")) as { permissions?: { allow?: string[]; ask?: string[]; deny?: string[] } }).permissions ?? {};

  it("denies the Read tool on app/.triage.env, the every-trip token file", () => {
    expect(permissions.deny, 'settings.json: add "Read(**/.triage.env)" to permissions.deny (audit SEC-04)').toContain("Read(**/.triage.env)");
  });

  // npm run setup saves the operator's credentials under app/.setup/operator/ and, when interrupted, app/.setup/pending/
  // (names come from setup.ts). Neither matches the .env rules, and bare Read is allowed.
  const denied = (path: string) =>
    (permissions.deny ?? []).some((rule) => {
      const glob = rule.match(/^Read\((.*)\)$/)?.[1];
      if (!glob) return false;
      const re = glob
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*\//g, "(?:.*/)?")
        .replace(/\*\*/g, ".*")
        .replace(/\*/g, "[^/]*");
      return new RegExp(`^${re}$`).test(path);
    });

  it.each([
    ["a set-aside operator file", join("app", setAsideFile("some-deployment"))],
    ["a pending setup file", join("app", pendingFile({ accountId: "acct" } as unknown as Answers))],
  ])("denies the Read tool on %s", (_name, path) => {
    expect(denied(path), `settings.json: add a Read deny rule covering ${path} (setup credentials, audit SEC-04)`).toBe(true);
  });

  it("asks before WebFetch, so an earlier saved approval cannot let it through", () => {
    expect(permissions.ask, 'settings.json: add "WebFetch" to permissions.ask (audit SEC-04)').toContain("WebFetch");
  });

  it("does not allow WebFetch without asking", () => {
    expect(permissions.allow?.filter((rule) => /^WebFetch\b/.test(rule)), 'settings.json: remove WebFetch from permissions.allow, a fetch asks first (audit SEC-04)').toEqual([]);
  });

  it("every script in .claude/hooks is wired to an event in settings.json", () => {
    const text = readFileSync(join(CLAUDE, "settings.json"), "utf8");
    for (const f of hookFiles) expect(text, `${f} is in .claude/hooks but settings.json never runs it: add it, or delete the file`).toContain(f);
  });
});

describe("skills", () => {
  it.each(skillDirs)("%s has a SKILL.md whose name is its folder and that says when to use it", (dir) => {
    const file = join(SKILLS, dir, "SKILL.md");
    expect(existsSync(file), `.claude/skills/${dir} has no SKILL.md`).toBe(true);
    const front = readFileSync(file, "utf8").match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    expect(front.match(/^name:\s*(.+)$/m)?.[1]?.trim(), `${file}: name: must be "${dir}"`).toBe(dir);
    expect(front.match(/^description:\s*(.+)$/m)?.[1]?.trim().length ?? 0, `${file}: needs a one-line description: that says when to use it`).toBeGreaterThan(20);
  });

  const tripSkills = skillDirs.filter((d) => d.startsWith("trip-"));
  it.each(tripSkills)("%s points at the trip README or states that a run never edits a skill (5.12)", (dir) => {
    const text = readFileSync(join(SKILLS, dir, "SKILL.md"), "utf8");
    expect(/trip-README\.md/.test(text) || /never edits? a skill/i.test(text), `.claude/skills/${dir}/SKILL.md must name .claude/skills/trip-README.md or say "a run never edits a skill"`).toBe(true);
  });

  it("the README says how a skill change is proposed (5.12)", () => {
    const readme = readFileSync(join(SKILLS, "trip-README.md"), "utf8");
    expect(readme, "trip-README.md: say a run never edits a skill").toMatch(/never edits a skill/i);
    expect(readme, "trip-README.md: say one trip's facts go into its data").toMatch(/one trip/);
    expect(readme, "trip-README.md: say a change every trip needs is a GitHub issue").toMatch(/gh issue create/);
    expect(readme, "trip-README.md: say the run files it with `npm run -s agent -- report`").toMatch(/npm run -s agent -- report/);
    expect(readme, "trip-README.md: keep the `Skill proposal:` block as the fallback when the report command fails").toMatch(/Only if the command fails[^\n]*Skill proposal:/);
    // trip-triage's own copy of the rule, and the other rules a skill must keep: scripts/trip-skill-rules.ts.
  });
});

/**
 * O.19: every hook passes quietly on a machine with none of the optional tools. A fresh clone, a PATH that holds only the
 * system directories (no CodeGraph, Codex, nvm, local runner or node_modules) and an empty HOME: each hook exits 0 with
 * nothing on stderr, and a commit runs no git hook.
 *
 * The clone is of a small fixture repository built here (the hooks, the settings and the two files they read), not of this
 * repository: CI checks this repository out sparsely (`blob:none`), and a clone of that cannot fetch its missing files offline.
 */
describe("a fresh clone on a machine with none of the optional tools", () => {
  const work = mkdtempSync(join(tmpdir(), "fresh-clone-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));
  const clone = join(work, "clone");
  const home = join(work, "home");
  mkdirSync(home);
  const env = { PATH: "/usr/bin:/bin", HOME: home, GIT_CONFIG_GLOBAL: join(home, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1", CLAUDE_PROJECT_DIR: clone };
  const git = (...args: string[]) => spawnSync("git", args, { cwd: clone, env, encoding: "utf8" });
  const hook = (name: string, input = "") => spawnSync(join(clone, ".claude", "hooks", name), { cwd: clone, env, input, encoding: "utf8" });

  it("clones a complete fixture repository", () => {
    const source = join(work, "source");
    const copy = (rel: string) => {
      mkdirSync(dirname(join(source, rel)), { recursive: true });
      copyFileSync(join(REPO_ROOT, rel), join(source, rel));
    };
    mkdirSync(join(source, "app", "scripts"), { recursive: true });
    writeFileSync(join(source, "app", "scripts", ".gitkeep"), "");
    for (const f of hookFiles) {
      copy(join(".claude", "hooks", f));
      chmodSync(join(source, ".claude", "hooks", f), 0o755);
    }
    for (const rel of [join(".claude", "hooks", "paid-review-guard.py"), join(".claude", "settings.json"), join("app", ".nvmrc"), join("app", "package.json")]) copy(rel);
    const inSource = (...args: string[]) => spawnSync("git", args, { cwd: source, env, encoding: "utf8" });
    for (const args of [["init", "--quiet", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--quiet", "-m", "fixture"]]) {
      const made = inSource(...args);
      expect(made.status, made.stderr).toBe(0);
    }
    const r = spawnSync("git", ["clone", "--quiet", "--local", source, clone], { env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    for (const tool of ["codegraph", "codex"]) expect(spawnSync("sh", ["-c", `command -v ${tool}`], { env, encoding: "utf8" }).status, `${tool} must be absent from the test PATH`).not.toBe(0);
  }, 60_000);

  it("the session start exits 0 with nothing on stderr", () => {
    const r = hook("session-start.sh");
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("CodeGraph: not installed");
  });

  it("the agent check exits 0 for an allowed call and says nothing", () => {
    const r = hook("agent-model.sh", JSON.stringify({ tool_input: { subagent_type: "task-builder", prompt: "x" } }));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("the paid review guard exits 0 for an ordinary command and says nothing", () => {
    const r = hook("paid-review-guard.sh", JSON.stringify({ tool_input: { command: "git status" } }));
    expect(r.status).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("the stop check exits 0 with a clean tree and with a changed file but no node_modules", () => {
    const clean = hook("stop-check.sh");
    expect(clean.status).toBe(0);
    expect(clean.stderr).toBe("");
    writeFileSync(join(clone, "app", "scripts", "fresh-clone-probe.ts"), "export {};\n");
    const changed = hook("stop-check.sh");
    expect(changed.status, changed.stderr).toBe(0);
    expect(changed.stderr).not.toContain("FAILED");
  });

  // The guard `command -v npm || exit 0`: with app/node_modules present and no npm to run, the hook has nothing to check and says nothing.
  const npmOnTestPath = spawnSync("sh", ["-c", "command -v npm"], { env, encoding: "utf8" }).status === 0;
  it.skipIf(npmOnTestPath)("the stop check says nothing when there is no npm on the machine", () => {
    mkdirSync(join(clone, "app", "node_modules"), { recursive: true });
    const r = hook("stop-check.sh");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("a commit runs no hook and prints no hook error", () => {
    expect(git("config", "core.hooksPath").stdout, "the repo must not point git at a hooks folder").toBe("");
    expect(existsSync(join(clone, ".git", "hooks", "pre-commit"))).toBe(false);
    git("add", "-A");
    const r = git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "--quiet", "-m", "probe");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
  });
});
