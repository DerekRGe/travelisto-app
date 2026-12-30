# How the tests work

For anyone who changes code and needs to know which test to write, which to run, and what the pipeline runs on its own. The history of how the suites were made faster (phase T) is in `docs/roadmap-done/phase-T.md` and, dated, in `docs/decisions.md` (2026-12-11 to 2026-12-14); this file says only how things are now.

## The layers

Put a new test in the cheapest layer that can fail for the right reason. A rule (who may do what, what a function answers, how a list sorts) is a unit or Worker test. A browser journey is for what only a browser shows: a person getting through real pages, layout, offline, two devices. The suite aims for about 30 browser journeys, not hundreds.

| Layer | Where | Runs in | Use it for |
|---|---|---|---|
| Unit | `app/src/**/*.test.{ts,tsx}`, `app/scripts/**/*.test.ts` (Vitest project `unit`) | Node, jsdom | Pure functions, client code, schemas, the repository's own scripts and checks |
| Worker | `app/worker/**/*.test.ts` (project `worker`) | Node, with the real Worker code | Routes, sign-in and membership checks, the write rules, the timer: whole requests through the real Worker against in-process databases |
| Trip database | `app/worker/trip-db/**/*.test.ts` (project `trip-db`) | workerd | The Durable Object and its migrations, and the contract with a real D1 |
| Smoke | `app/scripts/smoke/` | The built artifact under workerd, in Chromium (the security headers also in WebKit, which the iPhones run) | That the production build starts, serves its security headers and service worker, and the portal works |
| Browser journeys | `app/e2e/*.spec.ts` (Playwright) | A build of the app under workerd | What only a browser shows (see "Browser journeys") |

`app/vitest.config.ts` defines the three Vitest projects. They split the files exactly: a test file outside all of them never runs, and the test audit fails on one.

### The fixture trips

Every layer reads made-up trips at real places, one per trip shape, in `fixtures/trips/` (decided 2026-12-17). `fixtures/trips/index.json` lists them; exactly one is primary, and it is the plan every check reads by default (`scripts/content-root.ts`, `TRIP_CONTENT_ROOT` overrides it). A test that needs another trip asks for it by name: `fixtureRoot("<name>")` from `scripts/fixture-trips.ts`. `npm run preview:local` seeds all of them, each at its own local address. `scripts/fixture-places.test.ts` checks every trip's coordinates against a box for each place it names (`fixtures/trips/place-boxes.json`). How to add a trip: `fixtures/trips/README.md`.

### Mocks of the people, content and items hooks

`app/src/test/typed-mocks.ts` holds types only (no runtime import, so a hoisted `vi.mock` factory can use them): `PeopleMock`, `ContentMock` and `ItemsMock` for the factory, and `PeopleData`, `ContentData`, `ContentResult`, `PagesResult`, `ItemIndexData` and the like for what a hook returns or a test keeps in a variable. Every field is optional and a hook returns a deep partial of its real result, so a test names only what it reads, but a field the real type lacks or has typed otherwise is a typecheck error:

```ts
vi.mock("@/lib/people", () => ({ usePeople: () => ({ isTraveler: true, readOnly: false } satisfies PeopleData) } satisfies PeopleMock));
const people = vi.hoisted(() => ({ value: {} as PeopleData })); // a holder the test fills later; never Record<string, unknown>
```

TypeScript does not check the keys of an object an arrow function returns, hence the second `satisfies` at the hook. A fake function may take narrower arguments than the real one; what it returns and which fields exist are checked. `npm run typecheck` is the check; the audit (`untyped-mock`) refuses a factory without them.

### Worker tests

The harness (`app/worker/test-harness.ts`) runs the real Worker with no Cloudflare account or network:

- The shared database (D1) is an in-process stand-in over `node:sqlite` with every migration applied (`worker/test-shared-d1.ts`). One contract (`worker/test-d1-contract.ts`) runs against the stand-in and against a real D1 in workerd, so the two cannot drift apart. When the Worker starts to rely on something new from D1, add a case to the contract. Real D1 is still what the `trip-db` project, the smoke tests and the browser journeys use.
- Each trip's database is a stand-in Durable Object that runs the same `TripDbCore` over `node:sqlite`. A statement sent to the wrong home (a shared table on a trip database, or the reverse) throws.
- File storage is wrangler's local R2, started the first time a test touches a file. Most test files start none.
- The trip database is migrated once per test process; each trip's database starts as a copy.

Do not bind a whole number into a TEXT column: the two SQLite builds write sixteen-digit values differently, and the harness fails a test whose code does.

## What runs where

| When | What runs | Where it is defined |
|---|---|---|
| A pull request | `PR gate`: the scope step sorts what the change touches; then content checks, types, lint, the audit, unit tests, Worker tests, trip database tests, the build and the smoke tests as the scope calls for; `docs-drift` on every pull request. No browser journeys | `.github/workflows/pull-request.yml`, `verify.yml` |
| A push to `main` | Verify again (the build and smoke tests always; the other suites unless the merged pull request passed them on the same tree), then Deploy where `DEPLOY_ENABLED` is `true` (the maintainer's private deploy copy; the public repository deploys nothing) | `deploy.yml`, `.github/actions/already-tested` |
| Every night | The full browser suite, where the repository variable `NIGHTLY_BROWSER_TESTS` is `true` (the public repository, on GitHub's runners), and only when `main` has a commit since the last full run that finished | `browser-tests.yml`, `app/scripts/nightly.ts` |
| Every night, an hour later | Mutation testing on the source files that changed since the last night that finished, by the same switch | `mutation.yml`, `app/scripts/mutation.ts` |
| By hand | `gh workflow run browser-tests.yml --ref <branch>` runs the full suite on any branch; add `-f nightly=true` to behave as a night does | `browser-tests.yml` |
| Before you push | The checks that touch your change, from `app/` (see "Running tests") | `AGENTS.md` |

The `main` ruleset requires `PR gate` and the [**Test review**](#the-second-opinion) status. `PR gate` always reports: it fails unless the scope was worked out and every check the scope calls for passed. A change to `docs/` alone runs only the gate, whose `docs-drift` step runs on every pull request. Runner choices (GitHub's runners or a local runner) are in `docs/hosting/deploy-pipeline.md`.

Each piece of work runs once in a pipeline run. `app/scripts/smoke/workflow-gate.test.ts` fails on a repeated build, typecheck or test run, on a job with no time limit, and on the two runner modes running different commands.

Typical gate times on a local runner, measured 2026-12-12 (a quiet and a busy Mac): unit step about 1 minute, Worker tests about 1 minute (with `VITEST_MAX_WORKERS=6` in `ci/Dockerfile`; more workers measured slower), trip database tests about 20 seconds, smoke tests about 75 seconds, the whole gate 4 to 6 minutes. A change to the worker count needs both figures timed in the same sitting, turn about: two sittings an hour apart differ by 20%.

## Browser journeys

`app/e2e/` holds the journeys. Read `app/e2e/CLAUDE.md` before you add or change one; this section is the reference behind it.

- **They run against a build.** `app/playwright.config.ts` starts `e2e/serve-built.ts`, which prepares a sandbox in `app/.e2e/` (a copy of the Worker config, a `.dev.vars`, a fresh database with every migration applied, a copy of the plan), builds the app into `.e2e/dist` (never `app/dist/`) and serves it under workerd. The sandbox is rebuilt on every run, so your own `.dev.vars` and local data are never touched. The server's output is in `.e2e/server.log`. Edit the app while a run is going and the run does not see it.
- **One project by default.** A spec with no tag runs in the phone project (`mobile`, WebKit, iPhone 13). `@layout` runs in both projects, for a test whose answer depends on the screen, or whose phone half and laptop half walk different controls. `@laptop` runs in the laptop project (`desktop`, Chromium) only, for what exists only there (the sidebar, a keyboard shortcut). Never skip by project, `isMobile` or browser; the audit fails on it.
- **Accessibility scan.** `e2e/a11y.spec.ts` runs axe-core (WCAG 2.1 A and AA) on the portal's sign-in and trip list, Home, a day, the itinerary, Spend, Budget, Bookings, Settings and an open item sheet, at both widths, light and dark, in one core journey. A failure lists each rule, its impact, the selector and what to change. A finding that cannot be fixed yet goes in `ALLOWED` in `e2e/a11y.ts` with a reason; an entry that no longer matches fails the run. A new main page is added to the journey.
- **Core journeys.** `@core` marks the journeys the trip cannot work without: sign-in and invitations, one trip not seeing another, money, publishing the plan, a write made offline. `npm run test:e2e:core` runs them. Each must earn its seconds. Everything else runs in the full suite (`npm run test:e2e`).
- **Workers and servers.** Two workers by default (`E2E_WORKERS` changes it). Each worker has its own server and its own database (`e2e/servers.ts`), so tests cannot race on shared rows. Four workers failed a run on a busy machine.
- **Service workers are blocked** in journeys, because a service worker hides a page's requests from `page.route`. The service worker itself is tested on the build by the smoke suite. A journey that needs one says `test.use({ serviceWorkers: "allow" })`.
- **Shared state.** Journeys on one server share one database per trip. Make what you need through the API with a unique name and remove it in `finally` or `afterEach`. A journey that replaces or publishes the second trip's plan takes the lock in `e2e/plan-trip-lock.ts`.
- **Related journeys.** `npm run e2e:related -- <files>` prints, and runs, the specs that reach the pages those files draw (`--list` only prints). It reads `e2e/related-map.json`; a shared file answers with the core journeys. Remake the map with `npm run e2e:map` (a full run) after adding a spec or a page. The Stop hook (`.claude/hooks/stop-check.sh`) names related journeys that were not run; it does not run them.
- **No script filed as a test.** A script that only takes pictures goes under `app/scripts/`. A test that runs only when an environment variable is set is refused by the audit.
- **A stale test is fixed or deleted, never skipped.** A changed behaviour updates or deletes the test that pinned the old one in the same commit. A deleted test gets one line of reason in the pull request.

### A failing nightly test

It gets one of two answers in the next batch: the app is fixed, or the test is fixed or deleted. It is never parked as skipped; the audit already refuses an unconditional skip.

The nightly job (`app/scripts/nightly.ts`) decides three things. A night is due unless the last full run was of this very commit, which also makes up a night the runner was off. A failure opens one issue, "The nightly browser tests failed", or adds a comment to the open one, from a second job that holds the only token able to write an issue. Each full run records which tests every project skipped and since when; a test skipped 14 days in a row is listed in the run's summary and in the issue.

## Mutation testing

Stryker changes the code a little at a time (a "mutant": `>` becomes `>=`, a string becomes empty, a block is removed) and runs the tests that import the file. A mutant that no test fails on has **survived**: that change to the code would reach `main` with every test green (roadmap V.7).

**Every night** (`.github/workflows/mutation.yml`, `app/scripts/mutation.ts`) the files of `src/lib`, `src/shared`, `src/components/budget` and `worker` that changed since the last night that finished are mutated: not tests, test helpers, generated files, files of types only or deleted files. With no earlier night, the changes of the last 7 days.

- **Cap.** At most 1,000 lines a night (`MAX_LINES`), files left from an earlier night first, then the smallest. The report names every file left out, and it is mutated on a later night. A file longer than the cap runs alone. A night stopped for time (75 minutes) halves the cap for the next, and a file too slow even alone is set aside, named in the report, until it changes; a night that ends in time doubles the cap again.
- **Scores** are the percentage of mutants killed (or timed out, a loop the change made endless), per area: tonight's files, and every file measured so far. They are carried from night to night in the artifact `mutation-record` (`state.json`). Mutants in code that runs once, when its file loads (a constant, a table), are not tried: each would need every test, and on the first night they used up the time. The report counts them; they are in no score. There is no floor yet (V.8), so no score fails a night.
- **The issue.** Survivors go to "Surviving mutants from the nightly mutation test", not to the browser suite's issue. A night with none files nothing. A run that did not finish fails, says that nothing was measured, and the next night takes the same changes again (fewer at a time after a night stopped for time).

**On one file, on your machine**, from `app/` (after `npm run content`):

```sh
npm run mutation -- src/lib/spend-split.ts
```

It takes the heavy lane and prints the survivors and the score; `app/reports/mutation/mutation.json` has every mutant and the tests that killed it. It mutates the files **where they are** and puts them back when it ends, so do not edit `app/` while it runs. If it was killed, check `git status`: the originals are in `app/.stryker-tmp/backup-*`. (A copy elsewhere would break the tests that read `fixtures/` beside `app/`.)

A file that much of the app imports is slow: the tests that import it run once alone first, in one worker. Measured on 2026-12-29 with two workers: `src/lib/spend-split.ts` 208 mutants in 155 s; `worker/trip-db/migrate.ts` 19 mutants in 6 minutes, 5 of them that first run.

**Reading a survivor**: `src/lib/a.ts:57 ConditionalExpression to false` means the condition on line 57 can be replaced by `false` and nothing fails. Open the line and ask which input would tell the two apart.

- There is one: add it to the test (or sharpen an assertion that is too loose to notice).
- "No test runs this line": no test reaches it at all.
- There is none (the change makes no difference: `last < 0` against `last <= 0` when `last` is never 0): leave it. Do not write a test that pins the code's wording to kill it.

Tests that read source files as text (the style and people guards) are left out of a mutation run (`app/vitest.mutation.config.ts`): a mutated file is rewritten, so they would fail on any change to it. A test of this kind that is missing from that list stops the night at its first run, naming the test: add it there.

## The heavy lane

Several checkouts on one machine (git worktrees, one per agent) starting browser runs at once slow each other until short waits fail. `app/scripts/heavy-lane.ts` makes that wait its turn:

- **The heavy lane** admits one holder at a time: browser journeys, the smoke tests and Worker-test sessions.
- **The light counter** admits two at a time: `tsc -b`, lint, `vite build` and every Vitest run (`scripts/lane-run.ts` wraps the first three; `vitest.config.ts` takes it for the last).
- A holder's children skip the wait while the lock on disk still holds its token. A lock whose owner is gone is stale and is taken over; the processes still carrying its token are ended first.
- `npm run lane` prints who holds the lane, who waits and the last runs. `HEAVY_LANE=off` skips the lane by hand. A CI job runs on its own machine and skips it.

## Rules a test must follow

| Rule | Held by |
|---|---|
| A spec is tagged `@layout` or `@laptop`, or runs on the phone; no skip by project, `isMobile` or browser | `app/scripts/test-audit.ts` |
| No test is skipped unconditionally, no `.only` is committed, no two tests have the same body, no test file is collected by no runner or by two | the audit |
| No browser test runs only when an environment variable is set | the audit |
| A Worker test that checks a refusal pins the exact status (401, 403, 404 or 409): no `.not.toBe(200)`, no `toBeGreaterThanOrEqual(400)`, no `toBeLessThan(500)` on a response's status | the audit (`vague-status`) |
| No assertion only some runs reach: an `expect` inside an `if` (unless every branch asserts, or the condition reads the project, the screen size, an environment variable, or only a literal table's rows), after `&&`, or in a loop over a list the test has not first shown is not empty (an earlier `expect` that names it, or a literal table). A helper's own `if` is not followed | the audit (`conditional-expect`) |
| A `vi.mock` of `@/lib/people`, `@/lib/content` or `@/lib/items` returns its object `satisfies PeopleMock` (`ContentMock`, `ItemsMock`), and a hook of it that returns an object literal inline `satisfies` the hook's result type (`PeopleData`, `ContentResult`), so renaming a field the app reads fails typecheck in the tests that pretend it. The audit does not follow a hook that returns a variable or a helper's result, so a holder is typed `PeopleData`, not `Record<string, unknown>` | the audit (`untyped-mock`), `app/src/test/typed-mocks.ts` |
| A core (`@core`) journey tests the server it names: no `page.route` on `/api/*` or `content.json` in a core test, a hook of a spec that has one, or a helper it calls. State is made through the API and read back (a language is saved with `e2e/account-language.ts`, which puts the old one back). A route that has to stay is listed in the allow file as `core-route:<spec>` with the reason (none today); a journey that must rewrite a reply is not core | the audit (`core-route`) |
| A pull request that removes an `expect` or a test, deletes a test file or loosens a matcher says why, one line per file ([CONTRIBUTING.md](../../CONTRIBUTING.md#a-test-that-got-weaker)) | the `PR gate` (`app/scripts/test-weakened.ts`) |
| A new test goes in the cheapest layer that can fail for the right reason | `AGENTS.md`, `app/e2e/CLAUDE.md` |
| A changed behaviour updates or deletes the test that pinned the old one, in the same commit | `app/e2e/CLAUDE.md`, `.claude/agents/task-builder.md` |
| A test that pins a count taken from a loop it does not control is tied to the machine's speed: assert that the count grows or stops, not that it is exactly N | review |
| A page changed and its journeys were not run | Stop hook, as a message |

`npm test` runs the audit (`scripts/test-audit.test.ts`), so the unit step of the gate fails on a new finding. Run it alone with `npx tsx scripts/test-audit.ts` (`--all` also lists the allowed findings in `scripts/test-audit.allow.json`). It also finds dead files, dead exports, and files only tests reach.

## The second opinion

A model of another family reads the tests a pull request changed and says which plausible bug they would miss, and whether an assertion was weakened, deleted or mocked away (roadmap V.9 to V.13). It is a second opinion, not the proof: the rules above and the person who merges hold whatever a model says.

It has run on GitHub since 2026-12-30, through Copilot: waiting and stale called no model, each label bought one review ($0.02 to $0.17), a third label was refused, and a fork's pull request waited unpaid until labelled (pull requests #19 to #22). `gemini` as the provider has not been tried there. A copy turns it on in [self-hosting.md](../hosting/self-hosting.md#the-test-review); the settings are in [configuration.md](../hosting/configuration.md#github-actions-settings-for-the-test-review).

### When it runs

- `.github/workflows/test-review.yml` sets the commit status **Test review** on each pull request into the default branch, after its "Pull request checks" run. Setting it calls no model.
- **By itself.** With `TEST_REVIEW_DAILY` above 0, a review starts when a commit's "Pull request checks" end green, if an approver opened the pull request from a branch of the repository itself. After a push that changes what was read, the next one starts the same way.
- **By label.** On any other pull request (a fork's, or another person's), or where `TEST_REVIEW_DAILY` is unset, an approver puts `test-review` on. The review is of the head commit at that moment. The label is then taken off. One label buys one review.
- **The limits.** A pull request gets `TEST_REVIEW_MAX` paid reviews (2), however they start. `TEST_REVIEW_DAILY` is for the whole repository and the UTC day. Labelled reviews count towards it, but a label is never refused because the day is full.
- An approver is a login in `TEST_REVIEW_APPROVERS`, or the repository's owner when that is unset. Anyone else's label is ignored.
- It reads the pull request's head as text and never runs it. The script, the prompt and the model list are the default branch's.
- Claude Code cannot put either label on: `.claude/hooks/paid-review-guard.sh` refuses the command.

A test change is a change to a test file, a test helper, a mock, a browser journey or a test runner's settings. The review reads the diff of those, the changed tests at the head, and the source files they import, up to 200,000 characters. A larger change is sent in part: the tests' diffs always, then the diffs of the code it changed, then as many whole files as fit. The comment says how many were left out. When the tests' diffs alone are over the limit, no model is called.

### What the status says

| Status says | Check | What to do |
|---|---|---|
| Not configured | passes | Nothing. `TEST_REVIEW_PROVIDER` is unset or `off` |
| Not needed | passes | Nothing. No test changed (docs, Dependabot's package updates) |
| Waiting for the maintainer | pending | When the pull request is ready, an approver puts `test-review` on |
| Waiting: a review starts by itself | pending | Get the checks green |
| Paid reviews used today | pending | Re-run the commit's checks after 00:00 UTC, or an approver puts `test-review` on |
| Reviewing | pending | Wait |
| Reviewed, no blocker | passes | Read the comment. A `should-fix` or a `note` does not hold the merge |
| Blocker findings | fails | Fix and push. Where reviews do not start by themselves, put `test-review` on again. Or waive |
| Stale | pending | Something the reviewer read has changed. The status says whether a review starts by itself or needs `test-review` again |
| Gave no answer | fails | Read the comment for why. Re-run the checks (where reviews start by themselves) or put `test-review` on again, or waive |
| Paid reviews used | fails | No more reviews run, also after a later push. Only the waiver clears it |
| Too large to review (the tests' diffs alone are over the limit) | fails | Review by hand, then waive |
| Waived | passes | Nothing |
| `TEST_REVIEW_PROVIDER` must be off, copilot or gemini | fails | Correct the variable, then re-run the job |
| Could not be worked out | error | Re-run the job (Actions, Test review) |

A pull request into another branch gets no status. One opened before the workflow reached the default branch gets it with its next push. An outside contributor's gets it once a maintainer approves its checks run.

### The waiver

`test-review-waived` means "I read the tests; no review for this commit". An approver puts it on after the commit was pushed. It covers that commit only, so a later push needs a review or a new waiver. It is recorded in a comment.

### Stale

A push that leaves what the reviewer read unchanged keeps the result. One that changes a changed test or a source file it imports makes it stale. A browser journey imports little of the app, so for one, any app or Worker file the pull request changes counts too. A merge of the default branch that changes one of those files does too.

### Cost

The review's comment shows the model, the tokens and the estimated cost, from the prices in `test-review/models.json`. A model with no price there says "price unknown". A review that stops without an answer still counts as paid, unless no model was called. The bill itself is with the provider ([self-hosting.md](../hosting/self-hosting.md#the-test-review)).

### Which model reviews

`test-review/models.json` lists families in order. The reviewer is the first family that wrote none of the pull request, going by the "AI used" ticks and the commits' `Co-Authored-By:` trailers (`app/scripts/test-review-author.ts`). If every family the provider serves is excluded, no model is called and the status fails: review by hand and waive. The model is stepped up (more effort, or a larger model) when the change touches a `@core` journey, sign-in or membership, or money, or weakens a test.

### The benchmark, and new models

`test-review/benchmark/` holds made-up changes with known weak tests ([test-review/README.md](../../test-review/README.md)). Run on 2026-12-30 through Copilot (CLI 1.0.129), each case once, with the token counts the CLI reported:

| Model (effort) | Caught | Cost of all five | Missed |
|---|---|---|---|
| `gemini-4-hydrogen` (medium), the default | 5 of 5 | $0.084 | none |
| `gpt-5.3-codex` (medium), the next family | 4 of 5 | $0.083 | `core-rewrites-me` |

One run of five cases is a small sample: it shows the review works and what it costs, not how two models rank. From `app/`, with `TEST_REVIEW_PROVIDER` and its key set (for `copilot`, the Copilot CLI too):

- `npm run test-review -- --benchmark` runs the current model. Each case is a paid call.
- `npm run test-review -- --benchmark --model <id>` runs a candidate.
- `npm run test-review -- --base <commit> --head <commit> --dry-run` shows what would be sent, with full commit ids. It calls nothing and needs no key.

`.github/workflows/test-review-models.yml` looks for new models on the 1st of each month, and by hand. It is off unless `TEST_REVIEW_PROVIDER` is set. It opens, or adds to, the issue "New models for the test review" and switches nothing. Its first run only records the list. For `copilot` it reads what GitHub's documentation says Copilot offers, not what your plan has: check an id with `/model` in the Copilot CLI.

A candidate is taken only if it catches at least as many cases and its cost is acceptable, in a pull request that changes `test-review/models.json` and records the decision. Both halves were seen on GitHub on 2026-12-30: one run read and recorded Copilot's list, and a run with one id added opened the issue naming it. Gemini's list has not been read there.

## Running tests

From `app/`, on the Node version in `app/.nvmrc`:

| Command | Runs |
|---|---|
| `npx vitest related --run <files>` | The unit and Worker tests that import the files you changed. Check the output has a `Test Files … passed` line: the command exits 0 when it selects nothing |
| `npx vitest run <test file>` | One test file |
| `npm test` | All three Vitest projects |
| `npm run check:unit`, `npm run check:worker` | What the gate's unit and Worker steps run |
| `npx playwright test e2e/<file>.spec.ts` | One browser spec |
| `npm run test:e2e:core` | The core journeys |
| `npm run test:smoke` | The smoke tests (build first: `npm run build:artifact`) |
| `npm run typecheck`, `npm run lint` | Types and lint; both must exit 0 before you push |

Judge each check by its exit code. To profile a slow Worker test file: `NODE_OPTIONS="--cpu-prof --cpu-prof-dir=<folder>" npx vitest run --project worker worker/<file>.test.ts`; the largest `.cpuprofile` is the test process.

## Left out on purpose

- How Worker tests load the app (roadmap H.16). It changes what `vitest related` selects, not the gate's time.
- The second build and smoke run in Deploy. It is there on purpose: the deploy ships what it tested.
- Browser journeys on every pull request. A pull request runs the cheaper layers; the full suite runs every night, and a session runs the core journeys before the pull request is opened.
