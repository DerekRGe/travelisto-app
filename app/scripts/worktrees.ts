/**
 * Worktrees that are finished with (roadmap R.5). Each agent worktree holds its own `node_modules` (about 1.2 GB), and
 * nothing removed one when its work was merged: on 2026-12-04 twenty of them held 28 GB.
 *
 *   npm run worktrees               list every worktree but the main checkout, and say which can go
 *   npm run worktrees -- --remove   remove the ones that can go, and their branches
 *
 * A worktree can go when it is on a branch whose HEAD, read at that moment, is in `origin/main` or in the head commit of a
 * pull request merged into it (a squash merge puts one new commit on `main`, so the branch's own are never there; GitHub
 * is asked through `gh`, and without an answer such a worktree is kept); it has no uncommitted or
 * untracked file; the only ignored files in it are ones a build or a test run makes again (REBUILT below: a `.dev.vars`,
 * a `.env` or a database dump keeps it); it is not the one this command runs in; and it is not locked by a session that
 * is still running (Claude Code locks an agent's worktree and names its own pid in the reason). Anything else is kept and
 * the reason printed. A detached worktree is always kept: a commit made there has no branch to keep it. A branch is
 * deleted only while it still points at the commit that was judged, so one committed to a moment later is kept.
 */
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  /** The lock's reason, "" for a lock with none, null when not locked. */
  locked: string | null;
}
export type Verdict = { remove: true; head: string } | { remove: false; why: string };
/** A pull request merged into `main`: its head commit, and the one the merge put on `main`. */
export type Merged = { head: string; onMain: string };
/** The merged pull requests of the repository that is `origin`, whose head this clone holds. */
export type MergedHeads = (cwd: string) => Merged[];

const BASE = "origin/main";
/** Ignored paths that are made again by an install, a build or a test run. `git worktree remove` deletes ignored files without asking, so any other ignored file keeps its worktree. */
const REBUILT = [/(^|\/)(node_modules|dist|\.wrangler|\.vite|\.e2e|test-results|playwright-report|coverage|\.codegraph|\.preview|\.guide)\/$/, /(^|\/)public\/content\/$/, /(^|\/)\.DS_Store$/, /\.tsbuildinfo$/, /^\.impeccable\//];

function git(cwd: string, args: string[]): { out: string; ok: boolean } {
  try {
    return { out: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(), ok: true };
  } catch {
    return { out: "", ok: false };
  }
}

/**
 * Asks `gh` for the newest 200 merged pull requests of `origin` (left to itself, `gh` may ask a fork's upstream). A head this clone does not hold is fetched (GitHub keeps it as `refs/pull/<n>/head`):
 * an agent's branch may be in a batch branch that was pushed from another computer, or deleted here since.
 */
const askMergedHeads: MergedHeads = (cwd) => {
  const origin = git(cwd, ["remote", "get-url", "origin"]);
  if (!origin.ok) return [];
  let pulls: { number: number; headRefOid: string; mergeCommit: { oid: string } | null }[];
  try {
    pulls = JSON.parse(execFileSync("gh", ["pr", "list", "--repo", origin.out, "--state", "merged", "--base", "main", "--limit", "200", "--json", "number,headRefOid,mergeCommit"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }));
  } catch {
    return []; // no gh, not signed in, or offline: nothing is known to be squashed, so those worktrees are kept
  }
  const has = (oid: string) => git(cwd, ["cat-file", "-e", `${oid}^{commit}`]).ok;
  const missing = pulls.filter((p) => !has(p.headRefOid));
  if (missing.length) git(cwd, ["fetch", "--quiet", "--no-write-fetch-head", "origin", ...missing.map((p) => `refs/pull/${p.number}/head`)]);
  return pulls.flatMap((p) => (p.mergeCommit && has(p.headRefOid) ? [{ head: p.headRefOid, onMain: p.mergeCommit.oid }] : []));
};

/** `git worktree list --porcelain`, as records. */
export function parse(porcelain: string): Worktree[] {
  return porcelain
    .split(/\n\n+/)
    .filter((block) => block.startsWith("worktree "))
    .map((block) => {
      const field = (name: string) => block.split("\n").find((line) => line === name || line.startsWith(`${name} `))?.slice(name.length + 1);
      return { path: field("worktree") ?? "", head: field("HEAD") ?? "", branch: field("branch")?.replace("refs/heads/", "") ?? null, locked: field("locked") ?? null };
    });
}

/** The pid a Claude Code lock names, when that process is still running. */
export function liveLockOwner(reason: string, alive: (pid: number) => boolean = isAlive): number | null {
  const pid = Number(/\(pid (\d+)\b/.exec(reason)?.[1]);
  return pid && alive(pid) ? pid : null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function verdict(w: Worktree, here: string, mergedHeads: () => string[] = () => []): Verdict {
  if (here === w.path || here.startsWith(`${w.path}/`)) return { remove: false, why: "this command is running in it" };
  if (!w.branch) return { remove: false, why: "its HEAD is detached, so a commit made there has no branch; remove it by hand with 'git worktree remove'" };
  // The HEAD as it is now, not as it was when the worktrees were listed: someone may have committed since.
  const head = git(w.path, ["rev-parse", "HEAD"]);
  const isIn = (commit: string) => git(w.path, ["merge-base", "--is-ancestor", head.out, commit]).ok;
  if (!head.ok || !(isIn(BASE) || mergedHeads().some(isIn))) return { remove: false, why: `it has commits that are not in ${BASE} or a merged pull request` };
  const status = git(w.path, ["status", "--porcelain", "--ignored=matching"]);
  const lines = status.out.split("\n").filter(Boolean);
  if (!status.ok || lines.some((line) => !line.startsWith("!! "))) return { remove: false, why: "it has uncommitted or untracked files" };
  const local = lines.map((line) => line.slice(3)).filter((path) => !REBUILT.some((made) => made.test(path)));
  if (local.length) return { remove: false, why: `it holds ignored files that nothing makes again (${local.slice(0, 3).join(", ")}${local.length > 3 ? ", …" : ""})` };
  if (w.locked !== null) {
    const pid = liveLockOwner(w.locked);
    if (pid) return { remove: false, why: `a running session holds it (pid ${pid}); close that session first` };
    if (!/\(pid \d+\b/.test(w.locked)) return { remove: false, why: `it is locked${w.locked ? ` (${w.locked})` : ""}; unlock it with 'git worktree unlock' if it is yours` };
  }
  return { remove: true, head: head.out };
}

export function main(args: string[], cwd = process.cwd(), write: (text: string) => void = (text) => void process.stdout.write(text), ask: MergedHeads = askMergedHeads): number {
  const remove = args.includes("--remove");
  if (args.some((arg) => arg !== "--remove")) {
    write("Usage from app/: npm run worktrees [-- --remove]\n");
    return 1;
  }
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    write("Not inside a git checkout.\n");
    return 1;
  }
  const here = realpathSync(top.out);
  // Without a fetch a branch merged a minute ago still looks unmerged. A failed fetch (offline) only makes this more careful.
  git(here, ["fetch", "--quiet", "origin", "main"]);
  if (!git(here, ["rev-parse", "--verify", "--quiet", BASE]).ok) {
    write(`There is no ${BASE} to compare with.\n`);
    return 1;
  }
  const [mainTree, ...others] = parse(git(here, ["worktree", "list", "--porcelain"]).out);
  if (!mainTree) return 1;
  // Asked once, and only when a worktree is not plainly in `main`. A merge that is not in this clone's `origin/main` proves nothing.
  let heads: string[] | null = null;
  const mergedHeads = () => (heads ??= ask(mainTree.path).filter((p) => git(mainTree.path, ["merge-base", "--is-ancestor", p.onMain, BASE]).ok).map((p) => p.head));
  let kept = 0;
  let gone = 0;
  for (const w of others) {
    if (!existsSync(w.path)) continue; // `git worktree prune`, below, drops its record
    const name = `${w.path}${w.branch ? ` [${w.branch}]` : ""}`;
    const v = verdict(w, here, mergedHeads);
    if (!v.remove) {
      kept++;
      write(`keep    ${name}: ${v.why}\n`);
    } else if (!remove) {
      gone++;
      write(`can go  ${name}\n`);
    } else {
      if (w.locked !== null) git(mainTree.path, ["worktree", "unlock", w.path]);
      if (git(mainTree.path, ["worktree", "remove", w.path]).ok) {
        gone++;
        if (w.branch) git(mainTree.path, ["update-ref", "-d", `refs/heads/${w.branch}`, v.head]);
        write(`removed ${name}\n`);
      } else {
        kept++;
        write(`keep    ${name}: git would not remove it\n`);
      }
    }
  }
  git(mainTree.path, ["worktree", "prune"]);
  write(`${gone} ${remove ? "removed" : "can go"}, ${kept} kept.${!remove && gone ? " Remove them with: npm run worktrees -- --remove" : ""}\n`);
  return 0;
}

if (import.meta.filename === process.argv[1]) process.exitCode = main(process.argv.slice(2));
