/**
 * Q.4 (audit R1): scope selection classifies BOTH sides of a rename. `git diff --name-only` lists only the new path of a
 * rename, so moving executable code into docs/ looked like a docs-only change and skipped Verify. The scripts of the
 * workflows are run for real against throwaway git repositories (and a stub `gh`); nothing here touches GitHub.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const wf = (file: string) => readFileSync(join(root, "..", ".github", "workflows", file), "utf8");
/** The scope and manifest steps both runner modes use (.github/actions/pr-scope). */
const scopeAction = readFileSync(join(root, "..", ".github", "actions", "pr-scope", "action.yml"), "utf8");

/** The `run: |` body of the step in `yml` (a workflow or a composite action) that contains `marker`, with its indentation removed. */
function stepRun(yml: string, marker: string): string {
  const chunks = yml.split(/^(?= {4}(?: {2})?- )/m);
  const step = chunks.find((c) => c.includes(marker));
  if (!step) throw new Error(`no step with ${marker}`);
  const lines = step.split("\n");
  const body = lines.slice(lines.findIndex((l) => /run: \|/.test(l)) + 1);
  const indent = body.find((l) => l.trim())?.search(/\S/) ?? 0;
  const end = body.findIndex((l) => l.trim() !== "" && l.search(/\S/) < indent);
  return (end < 0 ? body : body.slice(0, end)).map((l) => l.slice(indent)).join("\n");
}

const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "rename-scope-"));
  const sh = (cmd: string, env: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync("bash", ["-eo", "pipefail", "-c", cmd], { cwd: dir, encoding: "utf8", env: { ...process.env, ...GIT_ENV, ...env } });
    if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (path: string, text = `${path}\n`) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("git init -q -b main");
  return { dir, sh, write, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A body big enough that git's rename detection sees the move as a rename. */
const BODY = Array.from({ length: 40 }, (_, i) => `export const line${i} = ${i};`).join("\n") + "\n";

/** What the scope step prints for a PR whose head commit does `change` on top of a base with `baseFiles`. */
function prScope(baseFiles: string[], change: string): Record<string, string> {
  const r = repo();
  try {
    r.write("app/scripts/pr-scope.ts", readFileSync(join(root, "scripts/pr-scope.ts"), "utf8"));
    for (const f of baseFiles) r.write(f, BODY);
    r.sh("git add -A && git commit -qm base");
    const base = r.sh("git rev-parse HEAD");
    r.sh(change);
    r.sh("git add -A && git commit -qm head");
    const head = r.sh("git rev-parse HEAD");
    const out = join(r.dir, "github-output");
    writeFileSync(out, "");
    const tmp = mkdtempSync(join(tmpdir(), "runner-temp-"));
    try {
      r.sh(stepRun(scopeAction, "id: scope"), { PATH: process.env.PATH ?? "", BASE_SHA: base, HEAD_SHA: head, GITHUB_OUTPUT: out, RUNNER_TEMP: tmp });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    return Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
  } finally {
    r.done();
  }
}

describe("the PR scope step sees both sides of a rename (R1)", () => {
  const code = { code: "true", claude: "false", e2e: "false", worker: "true" };
  const docsOnly = { code: "false", claude: "false", e2e: "false", worker: "false" };

  it("renaming executable code into docs/ still needs Verify", () => {
    expect(prScope(["app/worker/billing.ts"], "mkdir -p docs && git mv app/worker/billing.ts docs/billing.md")).toEqual(code);
  });
  it("renaming a workflow into docs/ still needs Verify", () => {
    expect(prScope([".github/workflows/deploy.yml"], "mkdir -p docs && git mv .github/workflows/deploy.yml docs/deploy-notes.md")).toEqual(code);
  });
  it("the reverse rename (docs into code) needs Verify", () => {
    expect(prScope(["docs/billing.md"], "mkdir -p app/worker && git mv docs/billing.md app/worker/billing.ts")).toEqual(code);
  });
  it("deleting code needs Verify", () => {
    expect(prScope(["app/worker/billing.ts", "docs/a.md"], "git rm -q app/worker/billing.ts")).toEqual(code);
  });
  it("a rename from app code into app/e2e/ still needs Verify (the old side is code)", () => {
    expect(prScope(["app/src/helper.ts"], "mkdir -p app/e2e && git mv app/src/helper.ts app/e2e/helper.ts")).toEqual({ ...code, e2e: "true" });
  });
  it("a rename inside docs/, a plain docs edit and a docs deletion stay docs-only", () => {
    expect(prScope(["docs/a.md"], "git mv docs/a.md docs/b.md")).toEqual(docsOnly);
    expect(prScope(["docs/a.md"], "echo more >> docs/a.md")).toEqual(docsOnly);
    expect(prScope(["docs/a.md", "README.md"], "git rm -q docs/a.md")).toEqual(docsOnly);
  });
  it("a rename from docs into .claude/ is a skill change, not code", () => {
    expect(prScope(["docs/s.md"], "mkdir -p .claude/skills/x && git mv docs/s.md .claude/skills/x/SKILL.md")).toEqual({ ...docsOnly, claude: "true" });
  });
});

describe("the evidence manifest step sees a renamed manifest (R1, same listing)", () => {
  it("a manifest moved into docs/evidence/manifests/ is still checked", () => {
    const r = repo();
    try {
      r.write("docs/evidence/old.json", BODY);
      r.write("app/scripts/evidence.ts", 'console.log("CHECKED " + process.argv.slice(2).join(" "));\n');
      r.sh("git add -A && git commit -qm base");
      const base = r.sh("git rev-parse HEAD");
      r.sh("mkdir -p docs/evidence/manifests && git mv docs/evidence/old.json docs/evidence/manifests/new.json && git add -A && git commit -qm head");
      const head = r.sh("git rev-parse HEAD");
      // The step collects this listing with `mapfile`, which macOS's bash 3.2 lacks: run the listing command itself.
      const listing = /< <\((git diff [^)]*)\)/.exec(stepRun(scopeAction, "mapfile"))?.[1] ?? "";
      expect(listing).toContain("--no-renames");
      expect(r.sh(listing, { BASE_SHA: base, HEAD_SHA: head })).toBe("docs/evidence/manifests/new.json");
    } finally {
      r.done();
    }
  });
});

/**
 * Only the NEW path of a file main has gained counts. With deploy-guard.yml gone (2026-11-30), a push that only renames
 * code into docs/ may start no run of its own, so an older run that stood down for it would leave both undeployed.
 */
describe("deploy eligibility counts the paths that start a run", () => {
  const run = (files: object[], status = "ahead"): string => {
    const dir = mkdtempSync(join(tmpdir(), "eligible-rename-"));
    try {
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "payload.json"), JSON.stringify({ status, files }));
      writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\ncat "${join(dir, "payload.json")}"\n`);
      chmodSync(join(dir, "bin", "gh"), 0o755);
      const out = join(dir, "github-output");
      writeFileSync(out, "");
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", stepRun(wf("deploy.yml"), "id: eligible")], { cwd: dir, encoding: "utf8", env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, SHA: "abc", GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: out } });
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(out, "utf8").trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it("main gained only a rename of code into docs/: no run for it may come, so this run deploys", () => {
    expect(run([{ filename: "docs/billing.md", previous_filename: "app/worker/billing.ts", status: "renamed" }])).toBe("deploy=true");
  });
  it("main gained that rename and a code change: the newer run deploys both", () => {
    expect(run([{ filename: "docs/billing.md", previous_filename: "app/worker/billing.ts", status: "renamed" }, { filename: "app/src/x.ts", status: "modified" }])).toBe("deploy=false");
  });
  it("a rename inside ignored paths is still ignorable", () => {
    expect(run([{ filename: "docs/b.md", previous_filename: "docs/a.md", status: "renamed" }])).toBe("deploy=true");
  });
  it("a rename from docs into code also counts", () => {
    expect(run([{ filename: "app/src/x.ts", previous_filename: "docs/x.md", status: "renamed" }])).toBe("deploy=false");
  });
});

/**
 * A second workflow (deploy-guard.yml) ran on every push to main until 2026-11-30, to start a deploy for a push that
 * did nothing but rename live code into an ignored path. It was removed (docs/decisions.md): main shows one run per
 * push, and such a push deploys with the next merge that changes code, or by hand.
 */
describe("a push to main starts one workflow", () => {
  it("deploy.yml is the only workflow that a push starts, and it keeps its path filter", () => {
    const dir = join(root, "..", ".github", "workflows");
    // Every form of the trigger: the block (`on:` then `push:`), `on: push` and `on: [push, ...]`.
    const onPush = readdirSync(dir).filter((f) => /^on:(?:\n(?: {2}.*\n)*? {2}push:| *push\b| *\[[^\]]*\bpush\b)/m.test(readFileSync(join(dir, f), "utf8")));
    expect(onPush).toEqual(["deploy.yml"]);
    const filter = wf("deploy.yml").match(/paths-ignore: \[([^\]]+)\]/)?.[1].replace(/["\s]/g, "").split(",") ?? [];
    expect(filter).toEqual(["docs/**", ".claude/**", "app/e2e/**", "*.md"]);
  });
});
