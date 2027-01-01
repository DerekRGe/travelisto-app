# How this was built

The engine was built almost entirely by AI coding agents (Claude Code), with its maintainer deciding what to build and reviewing what came back. This page says how that worked and gives the numbers, so someone deciding whether to trust, copy or contribute to it can see what is behind it. It is a description, not a recommendation.

## The numbers

Measured on 2026-12-16 on the private development repository, before this one was published. This repository starts from a single squashed commit (see [decisions.md](decisions.md), 2026-12-17), so the history counts below (days, commits, pull requests) cannot be worked out again from it; that history is not public. The other rows can be counted again on any checkout with the command beside them.

| What | Number | How to count it |
|---|---|---|
| Calendar days from the first commit (2026-12-04) to this page | 12 | history of the private repository; not public |
| Commits on `main` (private repository) | about 925 | history of the private repository; not public |
| Merged pull requests (private repository) | about 109 | history of the private repository; not public |
| Roadmap tasks finished and moved to `docs/roadmap-done/` | 197 | `grep -h "^- \[x\]" docs/roadmap-done/*.md \| wc -l` |
| Files tracked (before the evidence and private notes were removed) | about 1,650 | `git ls-files \| wc -l` |
| App and Worker source (TypeScript, without tests) | about 127,000 lines | the `.ts` and `.tsx` files in `app/src/` and `app/worker/`, tests left out |
| Test files and their lines | 536 files, about 78,000 lines | the `*.test.ts(x)` files in `app/src/`, `app/worker/` and `app/scripts/` |
| Test cases (`it(` and `test(`) | about 5,100 | count them in those files |
| Browser journeys | 47 spec files (the aim is about 30 journeys) | `ls app/e2e/*.spec.ts` |
| Database migrations | 100 | `ls app/migrations` |
| Agent skills, for working on the engine and on a trip's plan | 13 | `ls .claude/skills` |

The decisions that shaped it, with their dates, are in [decisions.md](decisions.md); the work that remains is in [roadmap.md](roadmap.md).

## How the work went

- **Plan first, in writing.** The design is in [architecture.md](development/architecture.md), what to do next in [roadmap.md](roadmap.md), what was decided in [decisions.md](decisions.md). Each roadmap task ends with a "done when" that an agent can check itself: a passing command, a test, a screenshot. "Looks done" does not count.
- **Phases, then batches.** Work is grouped into phases (an engine, accounts and sign-in, the plan in a database, hardening, a field guide, going public). A batch is one branch and one pull request per phase or group of related tasks, with one commit per task (since 2027-01-01 the pull request is squashed to one commit on `main`). Nothing is committed to `main` directly, because every push to `main` deployed until the project went public (since then the maintainer's app updates from `main` through a private copy).
- **Agents in parallel.** Tasks that do not depend on each other are started together, each agent in its own git worktree, each building one task and committing it. The session that started them checks each result itself (type check, lint, tests, by exit code) before merging it into the batch.
- **A different model reviews.** Before a batch's pull request opens, a second model reviews the branch; its findings are fixed or answered. The pull request template has a review contract for changes to sign-in, stored data, the write queue or the pipeline.
- **Rules live in checks, not in reminders.** What must always be true is enforced by a test, a lint rule or a hook whose error message says how to fix it: no trip's name in the engine, no deployment's domain in the code, every setting documented, every `npm run` in the docs real. [AGENTS.md](../AGENTS.md) is only a map.
- **A human decides and reads.** The maintainer decides what is built and what is left out (payments, analytics and an app store app were cut early, on purpose), and looks at what people will see before a pull request opens. Agents push branches, and merge a pull request once its checks pass, under standing rules the maintainer set; changes to the pipeline wait for the maintainer to read them.

## What it cost

The agents ran on the maintainer's Claude subscription; no per-token bill was kept, so no dollar figure is given here. Hosting one deployment costs US$5 a month plus a domain ([self-hosting.md](hosting/self-hosting.md)).

## What this does not show

Line counts and test counts say how much there is, not how good it is. The numbers above are for a project one person directs and a few people use. They are not a measure of how long the same work takes a team.
