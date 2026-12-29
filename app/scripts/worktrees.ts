/**
 * Worktrees that are finished with (roadmap R.5). Each agent worktree holds its own `node_modules` (about 1.2 GB), and
 * nothing removed one when its work was merged: on 2026-12-04 twenty of them held 28 GB.
 *
 *   npm run worktrees               list every worktree but the main checkout, and say which can go
 *   npm run worktrees -- --remove   remove the ones that can go, and their branches
 *
 * A worktree can go when it is on a branch whose HEAD, read at that moment, is in `origin/main`; it has no uncommitted or
 * untracked file; the only ignored files in it are ones a build or a test run makes again (REBUILT below: a `.dev.vars`,
 * a `.env` or a database dump keeps it); it is not the one this command runs in; and it is not locked by a session that
 * is still running (Claude Code locks an agent's worktree and names its own pid in the reason). Anything else is kept and
 * the reason printed. A detached worktree is always kept: a commit made there has no branch to keep it. A branch is
 * deleted with `git branch -d`, which refuses one that is not merged.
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
export type Verdict = { remove: true } | { remove: false; why: string };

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

export function verdict(w: Worktree, here: string): Verdict {
  if (here === w.path || here.startsWith(`${w.path}/`)) return { remove: false, why: "this command is running in it" };
  if (!w.branch) return { remove: false, why: "its HEAD is detached, so a commit made there has no branch; remove it by hand with 'git worktree remove'" };
  // The HEAD as it is now, not as it was when the worktrees were listed: someone may have committed since.
  const head = git(w.path, ["rev-parse", "HEAD"]);
  if (!head.ok || !git(w.path, ["merge-base", "--is-ancestor", head.out, BASE]).ok) return { remove: false, why: `it has commits that are not in ${BASE}` };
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
  return { remove: true };
}

export function main(args: string[], cwd = process.cwd(), write: (text: string) => void = (text) => void process.stdout.write(text)): number {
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
  let kept = 0;
  let gone = 0;
  for (const w of others) {
    if (!existsSync(w.path)) continue; // `git worktree prune`, below, drops its record
    const name = `${w.path}${w.branch ? ` [${w.branch}]` : ""}`;
    const v = verdict(w, here);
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
        if (w.branch) git(mainTree.path, ["branch", "-d", w.branch]);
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
