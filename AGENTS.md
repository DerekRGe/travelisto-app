# AGENTS.md

Instructions for any AI coding tool (and any human contributor) working in this repo. `CLAUDE.md` imports this file; the maintainer's own working habits are in a git-ignored `CLAUDE.local.md` and are not part of the project's rules.

One trip engine for many trips: one deployed app where a trip is data (its plan, people and theme), so a fix reaches every trip at once and a new trip needs no new repository or deploy. It started as a personal project for the maintainer, his friends and family. It is not sold. It is MIT-licensed so that people can host their own copy (decided 2026-12-15, roadmap phase O).

This file is a map. The detail lives in `docs/`, and procedures live in `.claude/skills/`. Keep this file short: add a line here only when it cannot be found by reading the code or `docs/`.

## Where things are

Every doc, grouped by reader: `docs/README.md`.

| Need | Read |
|---|---|
| What is being built and why | `docs/development/architecture.md` |
| What has been decided, with dates | `docs/decisions.md` |
| What to work on next, and each phase's done-when | `docs/roadmap.md` |
| A finished task's text, by its number | `docs/roadmap-done/phase-<id>.md` |
| How the engine's emails look | `docs/development/email-design.md` |
| How a trip skill grows, and the rules it must keep | `docs/development/trip-skills.md` |
| The cloud routine's saved prompt | `docs/development/routine-prompt.md` |
| Releases, versions and feature switches | `docs/hosting/releases.md` |
| Who the app is for and what it must do (Impeccable reads it) | `PRODUCT.md` |
| How the interface looks: theme roles, type, parts and rules (Impeccable reads it) | `DESIGN.md` |
| How the browser tests are being made faster, and what was measured | `docs/development/testing.md` |
| How to contribute, the fix or feature label, and how branches, pull requests, review comments and workflows are named | `CONTRIBUTING.md` |
| Hosting your own copy, start to finish | `docs/hosting/self-hosting.md` |
| How it was built, with numbers | `docs/how-this-was-built.md` |
| Every setting the Worker reads (`npm run docs-drift` keeps it whole) | `docs/hosting/configuration.md` |

## Rules with no exceptions

1. **Touch only this deployment's Cloudflare resources.** A deployment's Worker, D1 database and R2 bucket are named from one prefix (`npm run setup -- --prefix`, `docs/hosting/self-hosting.md`). Any Worker, database, bucket, route, Access policy or secret not under that prefix belongs to something else on the account and is not this repo's to touch (`CLAUDE.local.md` names what else is on the maintainer's account).
2. **Never commit to `main` directly.** Every change, docs included, goes through a pull request. A merge here deploys nothing: the maintainer's app runs from a private deploy copy that pulls from `main` (`docs/hosting/deploy-pipeline.md` section 7), so what is on `main` is what its next update ships.
3. **Nothing about one trip is written into the engine.** No trip name, place, person, currency or language goes into code, interface text, the sign-in pages, emails or notification templates; they come from trip data. The portal is called "Travelisto" and names no trip. One trip's people see another trip only if they are members of it.
4. **No secrets or personal data in git.** No keys, tokens, `.env` files, passport scans, booking references or email addresses. Do not open `private/`, `.env`, `local.env` or `*.p8` in any repo.
5. **Record what the maintainer decides.** A decision goes in `docs/decisions.md` with its date, and every doc it changes is updated in the same commit (`/record-decision`).
6. **Do not rebuild what was cut.** Payments, a Claude API module in the Worker, analytics, uptime monitoring, thirteen languages and an App Store app were taken out on 2026-12-03 (`docs/development/architecture.md` -> Left out). Keep the seams that make them additions later; do not build them.

## How to work here

- Start from `docs/roadmap.md`: the first unfinished item of the current phase. A task is done when its done-when in the roadmap is met and you have shown it: a passing command, a test, or a screenshot. "Looks done" is not evidence.
- The roadmap holds open tasks only (decided 2026-12-07). Tick a task in place while its batch is open; the batch's pull request moves its ticked tasks, text unchanged, to `docs/roadmap-done/phase-<id>.md`. Look a task number up there when it is not in `docs/roadmap.md`, and do not read those files otherwise.
- Every pull request gets a `fix` or a `feature` label, put on when it is opened: `gh pr create --label fix` (an unclear case is a feature). The `PR gate` fails without exactly one, and a feature that changes `app/src/` needs a `useSwitch(` in it.
- Name the branch `fix/short-name` or `feature/short-name`, and title the pull request with a plain sentence of at most 72 characters: no task id, no `feat:`. Fill in the template, "AI used" included, and run `npm run pr:check` before opening it. Pull requests are squashed. The rules, and the shape of the review comment: `CONTRIBUTING.md` -> Names.
- A doc-only pull request runs only the quick gate (`CONTRIBUTING.md`).
- Run the checks that touch your change before you push, from `app/`, on the Node version in `app/.nvmrc`: `npm run typecheck`, `npm run lint` and `npx vitest related <files> --run` (check the output has a `Test Files ... passed` line: the command exits 0 when it selects nothing). Judge each check by its exit code.
- Put a new test in the cheapest layer that can fail for the right reason: unit, then Worker test in workerd, then a browser journey. Aim for about 30 browser journeys in total, not hundreds. Before adding or changing a browser spec, read `app/e2e/CLAUDE.md`.
- Enforced rules belong in hooks, lint or tests whose error message says how to fix it, not in this file.
- CodeGraph is an optional local index (setup: `README.md` -> Developer setup). Where it is installed and indexed, query it before reading files; where it is not, use Read and Grep. In a git worktree it needs its own index (`codegraph init -y` at the worktree root, then `projectPath` set to that root).

## Conventions

These were learned the hard way in the earlier per-trip apps the engine replaced, and stay true here.

- **Each fact has one owner.** With the plan in the database, that owner is a table, never a second copy.
- **Writes are checked.** Every plan write goes through the Trip API and its schema; a person, the app and Claude Code all use the same path.
- **Never delete a decided-against option.** It becomes `rejected` with a reason and a date.
- **One name per destination and one word per decision.** People react to options, approve proposals and choose in a group decision. Interface text never says "vote".
- **New traveler writes go through the write queue; notifications through `notify()`; logs through the log module with a registered event.** Never `console.*`, and never emails, names, amounts, tokens or typed text in a log.
- **Dates** are ISO (`2027-02-08`), times 24-hour in the trip's own time zone.
- **Photos record their credit and source.** A photo of a place, in a trip or in the shared catalogue, needs its source page, its credit and the date it was found, and is a stored copy; no licence is required (decided 2026-12-10).

## Stack

React + Vite + TypeScript app, Hono API in one Cloudflare Worker, D1 (shared database), one SQLite Durable Object per trip, R2, Better Auth for sign-in, Resend for sign-in email, GitHub Actions for the checks and for deploying the maintainer's private deploy copy. Triage runs as a Claude Code routine and reaches trips through a command-line tool over the Trip API. The Worker holds no Claude API key.

`app/` is the engine: one build serves many trips, each with its own settings, theme and database (phase 1, done 2026-12-04). People sign in with emailed codes (Better Auth), by invitation only, and every trip request checks membership (phase 2, done 2026-12-04). People are account ids in trip data, never display names. Its checks run from `app/` on the Node version in `app/.nvmrc`, against the primary made-up trip in `fixtures/trips/` (its README lists the trips, at real places with made-up people, and says how a test asks for another); set `TRIP_CONTENT_ROOT` to build against another plan. Never put a real trip's plan in `fixtures/`. `npm run trip-neutral` fails on any real trip's people or places in code, tests or fixtures; the real words are in a git-ignored `app/scripts/trip-neutral.private.json` on the machine that runs it (the format is in `app/scripts/trip-neutral.rules.ts`), never in git. Operating a trip's database: `docs/hosting/trip-database.md`.
