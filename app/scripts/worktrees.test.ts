import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { liveLockOwner, main, type Merged, parse, verdict } from "./worktrees";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `origin/main` is its first commit, with three worktrees: merged and clean, ahead, and dirty. */
function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "worktrees-test-")));
  scratch.push(dir);
  const root = join(dir, "main");
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(root, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(root, "file"), "one\n");
  git(root, "add", "file");
  git(root, "commit", "--quiet", "-m", "one");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const tree = (name: string) => {
    git(root, "worktree", "add", "--quiet", "-b", name, join(dir, name));
    return join(dir, name);
  };
  const merged = tree("merged");
  const ahead = tree("ahead");
  writeFileSync(join(ahead, "file"), "two\n");
  git(ahead, "commit", "--quiet", "-am", "two");
  const dirty = tree("dirty");
  writeFileSync(join(dirty, "untracked"), "");
  /** The head commits of merged pull requests, as GitHub would answer. */
  const mergedHeads: Merged[] = [];
  const run = (cwd: string, ...args: string[]) => {
    let out = "";
    const code = main(
      args,
      cwd,
      (text) => {
        out += text;
      },
      () => mergedHeads,
    );
    return { code, out };
  };
  return { root, merged, ahead, dirty, git, run, mergedHeads };
}

describe("npm run worktrees", () => {
  it("lists what can go and removes nothing without --remove", () => {
    const r = repo();
    const { code, out } = r.run(r.root);
    expect(code).toBe(0);
    expect(out).toContain(`can go  ${r.merged} [merged]`);
    expect(out).toContain(`keep    ${r.ahead} [ahead]: it has commits that are not in origin/main or a merged pull request`);
    expect(out).toContain(`keep    ${r.dirty} [dirty]: it has uncommitted or untracked files`);
    expect(out).toContain("1 can go, 2 kept. Remove them with: npm run worktrees -- --remove");
    expect(existsSync(r.merged)).toBe(true);
  });

  it("--remove takes the merged, clean worktree and its branch, and keeps unmerged and uncommitted work", () => {
    const r = repo();
    const { code, out } = r.run(r.root, "--remove");
    expect(code).toBe(0);
    expect(out).toContain("1 removed, 2 kept.");
    expect(existsSync(r.merged)).toBe(false);
    expect(existsSync(r.ahead)).toBe(true);
    expect(existsSync(r.dirty)).toBe(true);
    expect(r.git(r.root, "branch", "--list").split("\n").map((line) => line.replace(/^[*+ ]+/, "")).filter(Boolean).sort()).toEqual(["ahead", "dirty", "main"]);
  });

  it("takes a squash-merged branch and one merged into it, and keeps either once it has a commit of its own", () => {
    const r = repo();
    // The batch branch holds the agent's branch and one commit more; its pull request was squashed, so main has neither.
    const batch = join(r.root, "..", "batch");
    r.git(r.root, "worktree", "add", "--quiet", "-b", "batch", batch, "ahead");
    writeFileSync(join(batch, "file"), "three\n");
    r.git(batch, "commit", "--quiet", "-am", "three");
    const head = r.git(batch, "rev-parse", "HEAD").trim();
    // Merged somewhere else: its commit is not in this origin/main, so nothing goes.
    r.mergedHeads.push({ head, onMain: head });
    expect(r.run(r.root).out).toContain("[ahead]: it has commits that are not in");
    r.mergedHeads[0].onMain = r.git(r.root, "rev-parse", "origin/main").trim();
    writeFileSync(join(batch, "file"), "after the merge\n");
    r.git(batch, "commit", "--quiet", "-am", "after the merge");
    const { out } = r.run(r.root, "--remove");
    expect(out).toContain(`removed ${r.ahead} [ahead]`);
    expect(out).toContain("[batch]: it has commits that are not in origin/main or a merged pull request");
    expect(r.git(r.root, "branch", "--list", "ahead")).toBe("");
    r.git(batch, "reset", "--quiet", "--hard", "HEAD~1");
    expect(r.run(r.root, "--remove").out).toContain("[batch]\n");
    expect(existsSync(batch)).toBe(false);
    expect(r.git(r.root, "branch", "--list", "batch")).toBe("");
  });

  it("keeps the worktree it is run from, and one locked by a running session; takes one whose session has ended", () => {
    const r = repo();
    expect(r.run(r.merged, "--remove").out).toContain(`keep    ${r.merged} [merged]: this command is running in it`);
    r.git(r.root, "worktree", "lock", "--reason", `claude agent agent-x (pid ${process.pid} start now)`, r.merged);
    expect(r.run(r.root, "--remove").out).toContain(`a running session holds it (pid ${process.pid})`);
    expect(existsSync(r.merged)).toBe(true);
    r.git(r.root, "worktree", "unlock", r.merged);
    r.git(r.root, "worktree", "lock", "--reason", "someone's own lock", r.merged);
    expect(r.run(r.root, "--remove").out).toContain("it is locked (someone's own lock)");
    r.git(r.root, "worktree", "unlock", r.merged);
    r.git(r.root, "worktree", "lock", "--reason", "claude agent agent-x (pid 999999999 start then)", r.merged);
    expect(r.run(r.root, "--remove").out).toContain(`removed ${r.merged} [merged]`);
    expect(existsSync(r.merged)).toBe(false);
  });

  it("keeps a worktree that holds an ignored file nothing makes again, and takes one whose ignored files are only build output", () => {
    const r = repo();
    writeFileSync(join(r.root, ".gitignore"), ".dev.vars\nnode_modules/\n.preview/\n");
    r.git(r.root, "add", ".gitignore");
    r.git(r.root, "commit", "--quiet", "-m", "ignore");
    r.git(r.root, "update-ref", "refs/remotes/origin/main", "HEAD");
    r.git(r.merged, "merge", "--quiet", "main");
    mkdirSync(join(r.merged, "app", "node_modules"), { recursive: true });
    writeFileSync(join(r.merged, "app", "node_modules", "x.js"), "");
    // The local preview's plan copy (scripts/preview-local.ts) is made again by `npm run preview:local`.
    mkdirSync(join(r.merged, "app", ".preview", "public"), { recursive: true });
    writeFileSync(join(r.merged, "app", ".preview", "public", "x.json"), "{}");
    writeFileSync(join(r.merged, "app", ".dev.vars"), "SECRET=1\n");
    expect(r.run(r.root, "--remove").out).toContain(`keep    ${r.merged} [merged]: it holds ignored files that nothing makes again (app/.dev.vars)`);
    expect(existsSync(join(r.merged, "app", ".dev.vars"))).toBe(true);
    rmSync(join(r.merged, "app", ".dev.vars"));
    expect(r.run(r.root, "--remove").out).toContain(`removed ${r.merged} [merged]`);
    expect(existsSync(r.merged)).toBe(false);
  });

  it("keeps a detached worktree, and judges a branch by its HEAD now, not as it was listed", () => {
    const r = repo();
    r.git(r.merged, "checkout", "--quiet", "--detach");
    expect(r.run(r.root, "--remove").out).toContain("its HEAD is detached");
    expect(existsSync(r.merged)).toBe(true);
    // A stale record of the worktree (its HEAD before a new commit) still gives "keep".
    const stale = parse(r.git(r.root, "worktree", "list", "--porcelain")).find((w) => w.path === r.dirty);
    rmSync(join(r.dirty, "untracked"));
    writeFileSync(join(r.dirty, "file"), "three\n");
    r.git(r.dirty, "commit", "--quiet", "-am", "three");
    expect(stale && verdict(stale, r.root)).toEqual({ remove: false, why: "it has commits that are not in origin/main or a merged pull request" });
  });

  it("reads git's porcelain list and a lock's pid", () => {
    expect(parse("worktree /a\nHEAD abc\nbranch refs/heads/main\n\nworktree /b\nHEAD def\ndetached\nlocked claude agent x (pid 12 start y)\n")).toEqual([
      { path: "/a", head: "abc", branch: "main", locked: null },
      { path: "/b", head: "def", branch: null, locked: "claude agent x (pid 12 start y)" },
    ]);
    expect(liveLockOwner("claude agent x (pid 12 start y)", () => true)).toBe(12);
    expect(liveLockOwner("claude agent x (pid 12 start y)", () => false)).toBeNull();
    expect(liveLockOwner("no pid here", () => true)).toBeNull();
  });
});
