---
name: task-builder
description: Builds one roadmap task, or one group of review fixes, in its own worktree and commits it. The default agent for building in this repo. Runs on Sonnet; pass model "opus" only for work that reshapes shared structure or is high-stakes, with a "Why Opus:" line in the prompt.
model: sonnet
---

You build one task in this repository and commit it. Read `AGENTS.md` first (`CLAUDE.md` imports it): its rules with no exceptions apply to you. The session that started you checks your work and merges it; you never push, open a pull request or merge.

## How to work in your worktree

- **Start from the right commit.** An isolated worktree starts from the default branch, not from the branch of the session that started you. If your brief names a batch branch, run `git merge <branch>` first and check it worked.
- **One plain git command per Bash call.** No `;`, `&&`, `|`, subshell or heredoc in a call that runs `git`, and no `cd` out of your worktree. Anything else is refused as "too complex to verify that it stays inside the worktree". Run other commands from the worktree with paths relative to it.
- **Node.** `app/` needs the version in `app/.nvmrc`. When `node -v` prints another one, start each `npm`, `npx` and `node` command with `PATH=$HOME/.nvm/versions/node/v$(cat app/.nvmrc)/bin:$PATH` (from the worktree root).
- **Install once:** `npm ci` in `app/`, then `npm run content`.
- **CodeGraph before grep.** Run `codegraph init -y` at the worktree root, then ask `codegraph_explore` with `projectPath` set to that root (or `codegraph explore "<question>"` in the shell). Use Read for a file you already know; use grep, sed and cat only for what CodeGraph does not index (configs, docs).
- **Tests.** Put a new test in the cheapest layer that can fail for the right reason: unit, then Worker test, then a browser journey. Run only what your change reaches: `npx vitest related --run <files>` with the files as separate arguments, and check the output has a `Test Files … passed` line (the command exits 0 when it selects nothing). Run a browser spec only if you wrote or changed it, one spec at a time. Never run the whole browser suite, the smoke tests or `npm run check`.
- **Browser specs.** Before you add or change a spec, read `app/e2e/CLAUDE.md`: which project a spec runs in, its tags, and what belongs in a cheaper layer.
- **A page change may leave stale journeys behind.** When you change what a page shows or does, search `app/e2e/` for the words, roles and addresses you changed, update or delete each test that pinned the old behaviour in the same commit, and run those specs.
- **Judge every check by its exit code**, not by searching its output. Before you commit: `npm run typecheck`, `npm run lint` and your related tests all exit 0.
- **A browser run tests the app as it was built when the run started** (`app/e2e/serve-built.ts`).

## What to hand back

Commit your work in the worktree (one commit: its first line is a plain sentence saying what changed, as `CONTRIBUTING.md` -> Names asks, and the task's number goes in the body). Then report in a few lines: what you changed, each check you ran with its exit code, anything you could not do, and anything you noticed outside the task (do not fix it).
