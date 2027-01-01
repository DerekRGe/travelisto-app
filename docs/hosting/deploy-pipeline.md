# Deploying from GitHub Actions

> Hosting your own copy? Start with [self-hosting.md](self-hosting.md): it deploys by hand from your own computer, which is the supported path and needs nothing here. This page is for deploying on every push to `main` with GitHub Actions, for the checks every pull request runs, and for the private copy the maintainer's app deploys from (section 7). The public repository itself deploys nothing.

The pipeline is `.github/workflows/`; [CONTRIBUTING.md](../../CONTRIBUTING.md#workflows) lists each workflow's name and when it runs. Pull requests run a scope check that sorts the changed files into classes (below), then the jobs the classes call for, and always the `PR gate` check, which is the one the `main` ruleset requires. A push to `main` runs Verify and then **Deploy**: D1 migrations, then `wrangler deploy` of the artifact the smoke tests ran against. **Deploy runs only while the repository variable `DEPLOY_ENABLED` is `true`.** Otherwise the run stays green and Deploy is skipped.

When a job fails on a timeout or a stalled download, re-run only that job (`gh run rerun <id> --failed`) instead of pushing again. To run the jobs on your own computer instead of GitHub's, see [runners.md](runners.md).

## 1. Cloudflare resources and configuration

Make the resources first, as in [self-hosting.md](self-hosting.md) steps 1 to 3: a D1 database, an R2 bucket and your own configuration file. Nothing of one deployment is written into the code. The domain, the portal's hostname, the sign-in From, the booking address, the issues repository and the Cloudflare account id are Worker variables or secrets, never lines in a tracked file.

What a deployment does keep in a file is its Cloudflare configuration: the names of its Worker, D1 database and R2 bucket, the database's id and the placement region. The tracked `app/wrangler.jsonc` is the upstream maintainer's own deployment (the check allows its `database_id` for that reason): do not edit it for yours. Copy `app/wrangler.example.jsonc` instead.

In the pipeline, the repository variable `WRANGLER_CONFIG` (Settings, Secrets and variables, Actions, Variables) names a configuration file in the checkout, as a path from `app/`. The build that ships (a push to `main`, or Run workflow) reads it. A pull request's build uses `wrangler.jsonc`. Unset, the pipeline deploys with the tracked `wrangler.jsonc`. `deploy.yml` applies the migrations with `npm run db:migrate:remote` (by the binding `DB`, with the same variable passed on as `--config`), then `wrangler deploy` ships that build.

`npm run deployment-neutral` rejects a deployment's ids in tracked files, so a self-hoster's git-ignored `wrangler.deploy.jsonc` is never in a checkout. A fork that wants Actions to deploy its copy needs a configuration file inside its checkout and a change to that check for itself. This is not a supported path: deploy by hand.

## 2. The Cloudflare API token

Cloudflare dashboard, My Profile, API Tokens, Create Token, Custom token. Name it `github-deploy`.

Permissions (all **Account**-level, scoped to the one account):

| Permission | Level | Why |
|---|---|---|
| Workers Scripts | Edit | `wrangler deploy` uploads the Worker, its assets and its cron trigger |
| D1 | Edit | `wrangler d1 migrations apply <your database> --remote` |
| Account Settings | Read | wrangler looks up the account |

No zone permissions and no Workers Routes permission: there is no route. Cloudflare's own "Edit Cloudflare Workers" template is wider (it adds KV, R2, routes and more) and also works. If a deploy fails on R2 (the `FILES` binding), add Workers R2 Storage: Edit. Restrict the token to the account (Account Resources, Include, that account only).

Sources: <https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/> (template), <https://developers.cloudflare.com/fundamentals/api/reference/permissions/> (permission names).

The account id is on the dashboard (Workers & Pages, overview, right-hand side). It is an identifier, not a credential.

## 3. GitHub settings (once; the pipeline cannot do these)

Repository, Settings.

The rules for `main` and the `production` environment are kept as files in `.github/settings/` and applied with a script, so the settings and the docs cannot drift. From `app/`, signed in with `gh` as an administrator of the repository:

- `npm run github:apply` creates or updates the ruleset, how pull requests are merged, the environment's branch policy, the labels in `.github/settings/labels.json` and the approval of outside contributors' runs, then reads everything back.
- `npm run github:check` only reads (GET) and compares with the files. It exits 1 and prints each mismatch.

What `main-ruleset.json` sets:

- A ruleset on the default branch, enforcement active, **no bypass actors**: nobody pushes to `main` or skips a check.
- No deleting the branch and no force-push.
- Changes only by pull request, squashed, with zero required approvals, conversations resolved before merge, and stale approvals not dismissed.
- Two required statuses, both set by GitHub Actions, with the branch required to be up to date: **`PR gate`** and **`Test review`**.

`repository.json` holds the same rule as the repository's own settings: squash merging is the only kind offered, and the commit takes the pull request's title, with the branch's commit messages (and their `Co-Authored-By:` trailers) below it ([CONTRIBUTING.md](../../CONTRIBUTING.md#merging)).

`PR gate` is the last job of `pull-request.yml`. It runs on every pull request, docs-only ones included, and fails unless the scope was worked out and whatever the scope calls for passed. The Verify jobs are not required themselves because they do not run on a docs-only pull request, and a required check that never reports would block it for good. Rename that job only together with the file.

`Test review` is a commit status that `.github/workflows/test-review.yml` sets on every pull request into `main`; its header lists what it can say. With no `TEST_REVIEW_PROVIDER` set it passes as "not configured" ([how to turn the review on](self-hosting.md#the-test-review)). Nothing can merge while a required status is never set, so run `npm run github:apply` only once that workflow is on `main` and a pull request has shown the status. A pull request opened before then gets it with its next push. If the workflow ever stops setting it, take `Test review` out of the ruleset (Settings, Rules) until it is fixed.

What `production-environment.json` sets: the `production` environment deploys from the branch `main` only (a custom branch policy with the one branch), with **the repository's owner as its required reviewer** (`reviewers` holds the placeholder `@owner`, which `apply` and `check` read as the owner of the repository they act on, so a fork needs no edit; a literal GitHub login names someone else, and `apply` looks up the numeric id). `can_admins_bypass` is `false`, so an administrator cannot skip the wait either. In a repository that deploys and has this reviewer, the Deploy job waits until that person approves it in Actions, so a merge by anyone else does not ship by itself. The build artifact (`app-dist`) is kept 7 days, so approve within 7 days of the merge or re-run the pipeline. On a fork owned by an organisation, `@owner` cannot be a reviewer (GitHub reviewers are people): `apply` stops and says to name an individual's login in the file; required approvals on pull requests do not fit one maintainer, since GitHub does not let an author approve their own. GitHub offers required reviewers on a private repository only on its Enterprise plan: on a private repository `apply` reports that GitHub refused the reviewer (the branch policy is still set) and `check` prints that row as `DEFERRED` (deferred until public) and says so in its last line.

In the public repository this environment holds no secrets and `DEPLOY_ENABLED` is unset, so nothing there ever waits for an approval; the settings are a second lock. The maintainer's app deploys from a private copy, which cannot have the reviewer: taking an update there is the deliberate step (section 7).

Then two steps the script does not do:

1. In the `production` environment (Settings, Environments), add the environment secrets `CLOUDFLARE_API_TOKEN` (the token from section 2) and `CLOUDFLARE_ACCOUNT_ID` (the account id).
2. Under Settings, Secrets and variables, Actions, Variables, add the repository variable `DEPLOY_ENABLED` with the value `true`. Until it exists, a push to `main` runs Verify and skips Deploy.

The Deploy job's condition is `github.ref == 'refs/heads/main' && vars.DEPLOY_ENABLED == 'true'` (`.github/workflows/deploy.yml`). A job-level `if` cannot read a secret, so a variable is the switch (`app/scripts/smoke/workflow-gate.test.ts` also forbids `secrets.` at job scope). Once the variable is `true`, a missing or wrong secret fails the run loudly. To turn deploys off again, delete the variable or set it to anything else.

## 4. The checks on a pull request

`.github/workflows/pull-request.yml`, with `verify.yml`. These are the names GitHub shows:

| Check | When it runs | What it runs |
|---|---|---|
| **What changed** (`changes`) | Every pull request, on GitHub's runners | The scope check below, and the evidence manifest check when the pull request adds one |
| **Verify** | Every pull request that is not docs-only, on GitHub's runners | Up to three jobs: **Content, types, lint & unit tests** (`check`, always); **Worker tests (1)** and **Worker tests (2)** (`worker-tests`, two runners; the trip database tests ride with half 2; left out when the code that changed is all client-side); **Production build & smoke tests** (`smoke`; left out when no code changed) |
| **PR gate** | Every pull request, docs-only ones included | Required (section 3). It checks the label, the title and "AI used" ([CONTRIBUTING.md](../../CONTRIBUTING.md#names)). It runs the docs-drift check (`app/scripts/docs-drift.ts`) on every pull request, since a docs-only one runs no unit tests, then the dependency steps below. On GitHub's runners it is the last job and reads the others' results. On a local runner (`CI_RUNNER_MODE` is `local`) it is the only job that runs: it works out the scope and runs the same checks itself, in one checkout, and **What changed** and **Verify** show as skipped |
| **Test review** (a commit status) | Every pull request into `main` | Required (section 3). `test-review.yml` sets it after **Pull request checks**, on GitHub's runners; it calls a model when an approver's label asks, or by itself up to a daily limit ([testing.md](../development/testing.md#the-second-opinion)) |

**Dependency steps (A.4).** Two steps of the gate, after docs-drift, run on every pull request (not on a label change), in both runner modes:

- **Dependency audit**: `npm audit --omit=dev --audit-level=high` in `app/`. It reads `package-lock.json` and asks the registry, so it needs no install and no secret, and it fails the gate on a high or critical advisory in what ships. It is not `npm run audit`, which is the repository's test-quality audit. A new advisory can therefore fail an unrelated pull request: fix it by updating the package (when Dependabot security updates are on, it usually has a pull request open), or re-run once the advisory is withdrawn.
- **Dependency review**: GitHub's `actions/dependency-review-action`, pinned like every action, which fails a pull request that adds a dependency with a high or critical advisory. It needs a public repository (or a paid security plan), so it is skipped while the repository is private (`github.event.repository.private`); it starts by itself when the repository goes public (with secret scanning and push protection). It posts no comment and uses the job's read-only token.

**Dependabot** (`.github/dependabot.yml`, decided 2026-12-21) opens pull requests only for security advisories in `app/`'s npm packages. There are no routine version-update pull requests (`open-pull-requests-limit: 0` turns them off) and no `github-actions` entry, because each Dependabot pull request runs this whole pipeline, which on the local runner takes the one Mac for ten minutes; workflow actions stay pinned and refreshed by hand (section 5, Pinned inputs). Security updates are a separate GitHub feature with their own limit on open pull requests, so the `0` does not stop them; they read the file's other options, so a security pull request carries the `fix` label (`labels: [fix]`, a label `.github/settings/labels.json` creates) that the `PR gate` needs. **The maintainer turns on "Dependabot alerts" and "Dependabot security updates"** (repository Settings, Advanced Security); until then nothing opens a pull request. GitHub parses the file once it is on the default branch (Insights, Dependency graph, Dependabot). `@playwright/test` (and `playwright`, `playwright-core`) are ignored: Playwright is updated by hand together with the smoke image, because `workflow-gate.test.ts` fails when the installed version and the image's tag differ. A Dependabot pull request comes from a branch in this repository, so it runs on whichever runner `CI_RUNNER_MODE` picks, with a read-only token and no secrets (the gate needs none). The label lands just after the pull request opens, so the first gate run can fail on it; the `labeled` run that follows re-checks the label (and needs the code run before it to have passed, so re-run that job if the label run says so). Review and merge these like any other pull request; the pull request's checks are the test.

The scope check (`app/scripts/pr-scope.ts`, run from the **base** branch's copy; a base without it, or with an older output format, makes every class true) prints four answers, and the gate requires what they call for:

| Class | Files | Runs |
|---|---|---|
| `code` | anything outside the rows below | All of **Verify**: check, worker-tests, smoke. With `worker=false` (every code file is in a client-side folder: `app/src/components`, `pages`, `app`, `portal`, or a top-level `.tsx` or `.css` in `app/src`), the Worker tests are left out |
| `claude` | anything under `.claude/` (skills, hooks, settings) | The unit checks (`check`) only, unless there is code too |
| `e2e` | anything under `app/e2e/` (the browser tests) | The unit checks (`check`) only, unless there is code too |
| docs | `docs/`, a markdown file in the repository root | Only the gate |

The unit checks are `npm run check:unit`: content, `tsc -b` (which includes the browser tests' own project, `app/tsconfig.e2e.json`), lint (which includes `e2e/`), and the unit tests, among them `claude-config.test.ts` and `trip-skills.test.ts`. A pull request with no code runs them alone, with no Worker suite and no smoke build. The gate fails a scope that is not plainly true or false, and fails when Verify was skipped or failed when it was due. Both runner modes decide from the same table: `workflow-gate.test.ts` runs each mode's decision for every row and fails if they differ.

The evidence check (`npm run evidence`) records the commit and a content identity of the tested tree when a command starts and ends. `changes` refuses a manifest whose commit moved or whose tree changed during the run. It is a process control, not an attestation.

**Renames.** Both sides of a rename are classified: the scope step lists the diff with `git diff --name-only --no-renames`, so code moved into `docs/` is a deletion of the code path plus an addition of the docs path, and still needs Verify. GitHub does not document whether the `paths-ignore` filter on a push looks at the old path of a rename. So a push that does nothing but rename live code into an ignored path may start no deploy: it ships with the next merge that changes code, or by hand (`gh workflow run deploy.yml --ref main`).

## 5. How a deploy runs

**A merge is not tested twice.** `deploy.yml` starts with the job **Already tested?** (`.github/actions/already-tested`). It answers yes only when the pushed commit is the one a merged pull request put on `main` (its squash commit), its tree is exactly the tree of that pull request's head commit, and the pull request's checks passed on that head in a run that checked the code (a run for a label change passes without doing so and does not count). Then Verify runs only the build and the smoke tests, and the deploy ships that artifact. Any other answer, an API error included, runs all of Verify. A run by hand ("Run workflow") always runs everything: that is how to test `main` in full. If the **Already tested?** job itself fails (the runner or the checkout, not its answer), the run stops before Verify and nothing deploys: re-run it.

**What does not deploy.** `deploy.yml` ignores a push to `main` that changes only `docs/`, `.claude/`, `app/e2e/` or a root markdown file, because the pull request that carried it already passed its checks and nothing built changed.

**The queue: the latest eligible commit wins.** One workflow run at a time (`concurrency: deploy-production`, `cancel-in-progress: false`), and a running deploy is never cancelled, so a migration and its upload always finish together. A `verify_only` dispatch ([runners.md](runners.md)) never deploys, so it queues in its own per-branch group and cannot displace a waiting production run. GitHub keeps only the newest waiting run and cancels older waiting ones, so a burst of pushes deploys the first and the last, not every one. Inside the serialized Deploy job, before it migrates, a step compares the run's commit with `main` (read-only compare API). It deploys if the commit is still the tip, or `main` has moved on only by files `deploy.yml` ignores. Otherwise it ends green with a notice and the newer run deploys.

**Pinned inputs.** Every remote action in `.github/workflows/` is pinned to a full commit SHA with its tag in a trailing comment, and the smoke container image to its index digest (`image: ...:v1.63.0-noble@sha256:...`; the tag must still equal the installed `@playwright/test`). `workflow-gate.test.ts` fails on an unpinned action or image. Pins are refreshed by hand, in a batch (Dependabot does not watch actions), with `npm run pins` (list) and `npm run pins -- --check` (asks GitHub and the registry whether each tag still resolves to its pin; it needs the network). To refresh a pin, resolve the new tag to a commit (`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`; if the object type is `tag`, follow it with `gh api repos/<owner>/<repo>/git/tags/<sha>`), edit every workflow that uses it, and re-run the check. For the image use `docker buildx imagetools inspect <image>:<tag>`. The repository setting "require actions to be pinned to a full-length commit SHA" is declared in `.github/settings/actions.json` (`sha_pinning_required`); `npm run github:apply` turns it on and `npm run github:check` reads it. A new repository starts without it.

**The live check.** The last step of Deploy requests the address in the repository variable `HEALTH_URL` and fails the run unless it answers `200` with this build's id (six tries, ten seconds apart). `GET /api/health` reads the shared D1 database once and answers `503` with `{ "ok": false }` when that fails, and `200` with `{ "ok": true, "version": "<first 8 characters of the commit>" }` otherwise, so a deploy that uploads and then cannot reach its database is a red run, and the previous version answering `200` while the new one spreads (or an old Worker with no `version`) does not pass it. It says nothing about a store's error and checks no trip. To turn it on, add the repository variable `HEALTH_URL` (Settings, Secrets and variables, Actions, Variables) with the **portal's** address, `https://<portal host>/api/health`. Use the portal's, not a trip's: a trip hostname looks the trip up in D1 before the health route runs, so with D1 down it answers a plain-text `503` and logs no `health.db_failed`; the portal's has no such lookup, so it answers the JSON `503` (`worker/health.test.ts`). The build id is the commit the build was made from (`__APP_VERSION__`); a build with no commit (it says `dev`) never matches, which cannot happen in this pipeline, where the build and the check share one run. With the variable unset, the step writes a notice in the run and passes, so a fork's pipeline is unchanged. The step cannot roll back for you: when it fails, the Worker is live (section 6).

## 6. If a deploy goes wrong

Cloudflare dashboard, your Worker, Deployments, roll back, or `cd app && npx wrangler rollback` (add `--config` with your configuration file when you use one). A rollback changes the Worker, never the schema: migrations stay applied. The boundary is in [architecture.md](../development/architecture.md) section 10 (Rollback boundary), with a row per migration: a rollback is supported only to a Worker built after migration 0061. Before that, roll forward with a fix instead. `app/worker/rollback.test.ts` shows it.

To stop deploys while you fix something, delete `DEPLOY_ENABLED` or set it to anything but `true` (section 3).

## 7. A private deploy copy

The public repository holds the code and no deployment: no Cloudflare keys, no domain, and `DEPLOY_ENABLED` unset. The maintainer's app deploys from a **private copy** of it (decided 2026-12-29), a second repository whose `main` only ever follows the public one. Nothing goes the other way: every code change is a pull request on the public repository.

- **Its remotes:** `origin` is the private copy, `upstream` the public repository. Clone the public one with `git clone -o upstream`, add `origin`, and make a push to the public one impossible from there: `git remote set-url --push upstream no-push`. Fill the empty copy once with `git push -u origin main`, before `DEPLOY_ENABLED` is set; after that only `update-copy` pushes.
- **Taking an update:** in a clone of the copy, from `app/`, `npm run update-copy`. It fetches both, lists the commits and the migrations that would arrive, says when this checkout needs `npm ci` or its runner controllers restarted, moves `main` forward and pushes it to `origin`; that push runs Verify in full and then Deploy, as in section 5. An update that brings only docs, `.claude/`, `app/e2e/` or root markdown starts no run, and the live build id stays as it was: nothing built has changed. `-- --dry-run` only lists. It refuses anything that is not a fast-forward (a commit made in the copy), a branch other than `main`, a tree with changes, and an `origin` that is the same repository as `upstream`. A deployed update is not undone by moving `main` back: roll the Worker back (section 6) and fix it in the public repository.
- **Its settings:** the `production` environment with the branch policy `main` and the two secrets (section 3), and the variables `HEALTH_URL`, `CI_RUNNER_MODE`, `DEPLOY_RUNNER_MODE` and, last, `DEPLOY_ENABLED`. Do not run `npm run github:apply` on it: its ruleset admits only pull requests to `main`, which would refuse the update's push.
- **It has no pull requests,** so a local runner can serve it ([runners.md](runners.md); start its controllers from the copy's clone, since they serve the repository that is `origin`). On a private copy with Actions minutes to spare, leave both runner variables unset and GitHub's runners do the work.
- **It runs no nightly browser tests:** those run in the public repository, once a night on its `main` as it then is. An update taken before that night has not had them; to be sure, look for a green run of that commit first, or start one there (`gh workflow run browser-tests.yml`).

## What the pipeline leaves out

- **Pull-request preview versions.** `preview_urls` is `false` and no preview is wired into the pipeline. `app/scripts/smoke/preview-config.ts` and its test are kept for adding one back.
- **Translation steps and a brand-page deploy.** Trip-specific, so not part of the engine's pipeline. The Worker holds no Claude key.
- **Cloudflare Access service tokens.** Sign-in is the app's own; the command-line tools send `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` only if you still put Access in front of a Worker.
