# Contributing

Thank you for helping. This is a small project, so the rules are short. The code is in `app/`; the rules for coding tools are in [AGENTS.md](AGENTS.md); every doc is listed in [docs/README.md](docs/README.md).

## Fix or feature

Every pull request carries exactly one label, `fix` or `feature`.

- **A fix makes something work as meant, with no new screen, layout or flow.** A wrong date, a broken button, a crash, a typo, a slow query.
- **Anything else is a feature.** A new page, a new control, a rearranged layout, a new step in a flow, a new setting.
- **An unclear case is a feature.** When you are not sure, choose `feature`.

Put the label on when you open the pull request: `gh pr create --label fix` (or `--label feature`). To change it afterwards: `gh pr edit <number> --add-label feature --remove-label fix`. Taking a label off runs the label check again; adding one does not, so if you opened the pull request with no label, add it and re-run the failed check.

### What each one means for shipping

- **A fix ships as it is.** It is in the maintainer's app at that app's next update, and in everyone else's copy with the next release. Merging deploys nothing by itself: this repository has no deploy (see [docs/hosting/deploy-pipeline.md](docs/hosting/deploy-pipeline.md) section 7).
- **A feature ships turned off.** It is gated by a feature switch and turns on when its release is published (see [docs/hosting/releases.md](docs/hosting/releases.md)). In the code, declare the switch in `SWITCHES` (`app/src/shared/switches.ts`) and gate the new page or component with `useSwitch("<name>")` (`app/src/lib/switches.ts`).

### What the check enforces

The `PR gate` check fails a pull request that:

- has neither label, or both;
- is a `feature` that changes a page or component under `app/src/` (tests do not count) and adds no `useSwitch(` call in it.

A pull request that changes nothing under `app/src/` (documentation, workflows, scripts, the Worker) still needs a label; either one passes.

It also fails on a title or an "AI used" section that breaks the rules under [Names](#names), and warns about a branch that does.

The check is the one in `main` (the base branch's `app/scripts/pr-kind.ts`), never the pull request's own copy, so a pull request cannot change the rule it is judged by. The one exception is the pull request that brought the switch machinery and this check in: `main` had no check yet, so its label was not checked (the gate says so in a notice). Its new screens (the version line in Settings and the platform admin's list of switches) are part of that machinery and are not behind a switch.

## Names

The same rules for a person and for any coding tool, so the lists on GitHub read as one.

| What | Rule | Example |
|---|---|---|
| Branch | `fix/short-name` or `feature/short-name`, the same word as the label; lower case, words joined by `-`. Work on docs or the pipeline is a `fix` unless it adds something new | `fix/reads-together` |
| Pull request title | A plain sentence saying what changed, starting with a capital, with no full stop, 72 characters at most | `A trip's data is read in one call` |
| Commit on a branch | The same kind of sentence. An AI tool that wrote any of it is named in a `Co-Authored-By:` trailer | `A missing rate no longer hides the total` |

- **No task id and no prefix in a title** (`G.11:`, `feat:`, `Phase E:`). The title becomes the commit on `main` and a line of the release notes, where the label already sorts features from fixes. Name the task or the issue in the body.
- **Made by a tool, and left as they are:** `release/v1.2.0` and "Release v1.2.0" (`npm run release`), and Dependabot's.
- **Check before you open it**, from `app/`: `npm run pr:check -- --title "..." --body-file body.md --label fix`. The `PR gate` runs the same rules. A title or a body can be edited, so a wrong one fails: edit it, then re-run the job (an edit does not start one, so an edit after the gate has passed is not checked either; without the right to re-run, your next push does it). A branch cannot be renamed without closing its pull request, so a wrong one only warns. A fork's branch is its owner's to name.

### Merging

**Every pull request is squashed** (decided 2027-01-01): one commit on `main`, with the pull request's title and number. GitHub offers nothing else here. The commits of the branch stay on the pull request's page. Git does not see a squashed branch as merged, so `git branch -d` refuses it. Delete it only when it is exactly what was merged, so that a commit never pushed is not lost:

```
test "$(git rev-parse <branch>)" = "$(gh pr view <number> --json headRefOid -q .headRefOid)" && git branch -D <branch>
```

### The review comment

A pull request reviewed before it was opened says so in its first comment, in this shape:

```
<!-- pr-reviewer:done -->
## Pre-PR review: passed

Reviewer: Codex, 2 rounds.

| Finding | Severity | What was done |
|---|---|---|
| A refused file was said to be saved | blocker | Fixed, with a test |

Checks: typecheck, lint, related tests, docs-drift.
```

The heading says `passed` or `open findings`, as it stands after the fixes. With nothing found, write "No findings." in place of the table. The first line is for the maintainer's review bot, which then does not review it again. The test review writes its own comment, headed `## Test review: ...`.

### Workflows

| Name on GitHub | File | When |
|---|---|---|
| Pull request checks | `pull-request.yml` | Every pull request |
| Test review | `test-review.yml` | After a pull request's checks, or a review label |
| Test review: label | `test-review-label.yml` | A label is put on a pull request; it wakes the test review |
| Test review: model list | `test-review-models.yml` | Every month |
| Main checks and deploy | `deploy.yml` | A push to `main`; the deploy is skipped unless the repository turns it on |
| Nightly browser tests | `browser-tests.yml` | Every night, and by hand |
| Nightly mutation tests | `mutation.yml` | Every night, and by hand |
| Verify | `verify.yml` | Called by the two that check code; never on its own |

A new workflow gets a name in sentence case that says what it does or when it runs, `Family: part` when it belongs to another one, and a row here (`workflow-gate.test.ts` fails without it). A job or a step is named for what it does, never with a `matrix` value in it. **Some names are read by scripts, so leave them:** the jobs `PR gate` and `What changed`, the step `Decide what to run`, the start of the run title `PR #<number> `, the workflow files' own names, and the titles of the issues the nightly and monthly runs add to. A workflow that `test-review.yml` waits for is renamed in both files at once.

## Setup

1. **Node:** the version in `app/.nvmrc` (`nvm use` from `app/`). Then `cd app && npm ci && npm run content`.
2. **See the app:** `npm run preview:local` from `app/`. One command writes a local `.dev.vars` from `.dev.vars.example` (made-up values) when it is missing, sets up and seeds the local database with a made-up trip that has something on every page, starts the dev server and prints the trip's and the portal's addresses. No Cloudflare account and no keys are needed.
   - A "Preview" bar across the top of every page (one line until opened) sets the day the app thinks it is (planning, final week, on the trip, after, or any date), signs in as a seeded account of each kind (owner, traveler, follower, platform admin, not a member), and shows the app at the size of a laptop, phone or tablet in a frame. Both work only on your machine: a deployed app has none of it (`app/worker/dev.ts`).
   - Plain `npm run dev` starts the same server without the panel.
3. **A guide made from the running app** (optional): `npm run guide` writes `app/.guide/index.html` (the code is in `app/scripts/guide/`). It drives Chromium, so run `npx playwright install chromium` once from `app/` (the command checks for it first and says so when it is missing). It takes the heavy lane, so run one at a time on a machine; `--base` only accepts a preview on your machine.
4. **CodeGraph** (optional): a local code index that coding agents query before reading files. Install the CLI with `npm install -g @colbymchenry/codegraph`, index the repository with `codegraph init -y` at its root (a few seconds; `.codegraph/` is ignored by version control), then restart Claude Code and approve the `codegraph` server it offers from `.mcp.json`. Without it, agents use Read and Grep; the session-start hook tells them which applies. A worktree needs its own index (`codegraph init -y` at the worktree root).
5. **Agent worktrees** (optional): each one under `.claude/worktrees/` holds its own `node_modules` (about 1.2 GB). From `app/`, `npm run worktrees` lists them and says which can go (on a branch merged into `origin/main`, squashed or not, nothing uncommitted, no ignored file but build output, no running session holding it); `npm run worktrees -- --remove` removes those and their branches.
6. **Local CI** (optional): see "The whole pipeline on your own computer" below.

Everything runs against the primary made-up trip in `fixtures/trips/` (`fixtures/trips/README.md` lists the trips and says how to add one); `npm run preview:local` seeds every one of them. Never put a real trip's plan in the repository; `npm run trip-neutral` fails on a real trip's people or places in code, tests or fixtures. To build against another plan, set `TRIP_CONTENT_ROOT`.

## The checks

From `app/`:

| Command | What it checks |
|---|---|
| `npm run typecheck` | Types, for the app, the Worker, the scripts and the tests |
| `npm run lint` | Style and mistakes (Biome) |
| `npx vitest related <files> --run` | The unit and Worker tests that reach the files you changed. Check the output has a `Test Files ... passed` line: it exits 0 when it selects nothing |
| `npm run docs-drift` | Every setting the Worker reads has a row in `docs/hosting/configuration.md`, and the docs' links and commands are real |
| `npm run trip-neutral` | No trip's name, place or person in the code |
| `npm run deployment-neutral` | No domain, account id or repository of one deployment in the code |
| `npm test` | The whole unit and Worker suite |

Judge each check by its exit code. Put a new test in the cheapest layer that can fail for the right reason: a unit test, then a Worker test, then a browser journey. Before adding or changing a browser spec read `app/e2e/CLAUDE.md`; there are about 30 journeys in all, so most behaviour belongs in a cheaper layer.

### The whole pipeline on your own computer

`npm run ci:local -- verify` (from `app/`) checks the committed `HEAD` in Docker the way the pull request pipeline does: the Worker suites and the Chromium and WebKit smoke tests too. It needs Docker (on a Mac, Lima, see [docs/hosting/runners.md](docs/hosting/runners.md)). `npm run ci:local -- --help` lists the rest.

### Using your own runner

Pull requests from forks run on GitHub's hosted runners. If you work on your own fork and would rather not spend your Actions minutes, `npm run ci:local` registers a short-lived runner of your own on your fork's repository, runs the jobs there and removes it. [docs/hosting/runners.md](docs/hosting/runners.md) has the commands (`start`, `status`, `mode`, `stop`) and what to do when a runner goes offline.

## Working on a change

- Open a pull request; nothing is committed to `main` directly, because the maintainer's app updates from `main` and every release is cut from it.
- Run the checks that touch your change before you push, from `app/`: `npm run typecheck`, `npm run lint` and `npx vitest related <files> --run`. Use the Node version in `app/.nvmrc`.
- The pull request's checks must pass before it merges. A change to `.github/` is read by the maintainer before it merges. A merge runs the checks on `main` again and deploys nothing.
- Never commit secrets, `.env` files, personal data or one trip's real plan. Trip details come from trip data and are never written into the code, the interface text or the emails.

## Changing the interface

Read [DESIGN.md](DESIGN.md) and [PRODUCT.md](PRODUCT.md) first. Every trip brings its own colours and fonts; the roles, sizes, shapes, shadows, parts and rules in `DESIGN.md` hold in every trip, and each rule there says what enforces it.

- **The checks that guard it** run with `npm test`, and each says how to fix a failure: `no-raw-style-values` (hex colours, one-off font sizes), `no-px-font-sizes`, `no-px-breakpoints`, `no-eyebrows`, `no-hand-shadows-radii` (the two shadows, the corner scale), `no-arbitrary-spacing` (the 4px scale), `no-vote-in-text` (react, approve, choose), `one-status`, `linkTouch` and `iconOnly` (touch size, words not icons), `shared/theme.test.ts` (contrast), `nav.test.ts`, `scripts/i18n.test.ts` and `npm run trip-neutral`. The core browser journeys also run an accessibility scan. A rule that is a judgement ("don't drift toward a booking site") is for the reviewer, and for `/impeccable critique` if you have it.
- **Look at it, at both widths and both themes.** From `app/`, `npm run preview:local` runs the app on your machine with made-up trips. `npm run preview:local -- --no-assistant` shows it as a host that runs no assistant has it. Check the page at 390px wide and at laptop width, in light and in dark, and in two looks that differ (a serif look with a backdrop, and one without): the Preview bar switches the look, the theme and the account.
- **Add screenshots to the pull request**: the phone (390px) and the laptop, light and dark, for each page you changed.
- A change to `DESIGN.md`, `PRODUCT.md` or one of the guard tests is a change to the rules and is read by the maintainer (`.github/CODEOWNERS`).

## Pull requests

The title, the branch and the label follow [Names](#names). The template asks what you changed and why, whether an AI tool wrote any of it, which checks you ran and what you left out; its last two sections are deleted when they do not apply. Keep its headings: the `PR gate` reads "AI used" and "Tests weakened". Say so either way: AI-written changes are welcome and are read the same as any other. Tick every model family you used under "AI used": the test review picks a reviewer from another family, so a missing tick can let a model mark its own work. Commit trailers (`Co-Authored-By:`) are read too and can only add a family. `.github/`, `.claude/`, `AGENTS.md` and `docs/` have code owners (`.github/CODEOWNERS`): a change to them requests the maintainer's review, and the maintainer merges changes to `.github/`.

### A test that got weaker

Update or delete a test freely when the behaviour it pinned changed, but say why. The `PR gate` counts, against the base, the `expect` calls and tests a pull request removes, the test files it deletes and the matchers it loosens (`toBe` or `toEqual` to `toBeTruthy`, `toBeDefined`, `toContain` or `toBeGreaterThan(0)`). When it finds any, the pull request body needs a `Tests weakened:` section with one line per file: the file's path, then why the test no longer needs what it lost.

```
Tests weakened:
- app/src/lib/spend.test.ts: dropped the expect on the old rounding, which the new split no longer does (covered by the three-way case)
```

Without it the gate fails and shows this example. The body is read fresh, so add the section and re-run the job. The check is the base branch's `app/scripts/test-weakened.ts`, never the pull request's own copy. If a test got weaker by mistake, restore it instead.

### A second opinion on your tests

A pull request that changes tests gets a **Test review** status that stays pending. Where this repository has the review turned on, a model reads the tests once the maintainer asks for it, when the pull request is ready (the maintainer's own start by themselves). You pay nothing and you cannot start it: a label counts only when an approver puts it on. You have nothing to do but wait, and fix a `blocker` if the review finds one. A push after the review that changes what it read makes it stale, and the maintainer decides whether to ask again. Where the review is off, the status passes as "not configured". What each status means: [docs/development/testing.md](docs/development/testing.md#the-second-opinion).

## Reporting a problem

Use an issue template. A problem in the engine itself asks for the app's version (Settings, Help and account, "Version ..."). A problem with only your own copy's setup (a Cloudflare setting, a domain) is yours to fix; [docs/hosting/self-hosting.md](docs/hosting/self-hosting.md) and [docs/hosting/configuration.md](docs/hosting/configuration.md) are the references. Never paste an email address, a booking reference or a token into an issue. A self-hosted app's own feedback issues end with a "Report this upstream" link that opens a prefilled issue here carrying only the version and the page, never what a traveler typed.

## More

[docs/hosting/self-hosting.md](docs/hosting/self-hosting.md) hosts a copy, [docs/hosting/configuration.md](docs/hosting/configuration.md) lists every setting, [docs/how-this-was-built.md](docs/how-this-was-built.md) tells how the project is made, and [docs/hosting/releases.md](docs/hosting/releases.md) covers versions.
