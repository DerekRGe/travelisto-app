# Local CI runners

Run the pipeline's checks on your own computer, in Docker, or register a short-lived GitHub Actions runner on your own machine so the jobs do not spend GitHub's hosted minutes. This is optional. The pipeline itself is described in [deploy-pipeline.md](deploy-pipeline.md); you do not need either page to host a copy by hand ([self-hosting.md](self-hosting.md)).

Hosted runners are the default. A public repository gets them free; a private one has a monthly allowance.

## Commands

From `app/`, with the Node version in `.nvmrc` and after `npm ci`:

| Command | What it does |
|---|---|
| `npm run ci:local -- verify` | Runs the workload in the active Linux Docker engine, including both Worker shards, the trip database tests, the Chromium and WebKit smoke tests, and the artifact checksums. It copies a Git bundle of the committed `HEAD`, with its history, into the container. Logs and the exit status come from Docker. The container is removed on completion or Ctrl+C. |
| `npm run ci:local -- preflight` | Boots a temporary Lima VM, builds the runner image, and exercises the workspace, tool and runner-executable mounts against its Docker daemon and the pinned smoke job image. It also makes the package cache as `start verify` does, checks it, and fails if the runner container can write to it. It deletes the VM after the probe. |
| `npm run ci:local -- start verify` | Starts a foreground controller and a disposable GitHub runner for verification and workflow control jobs. Keep this terminal open. The controller keeps the Mac from idle-sleeping while it runs (`caffeinate`). If the Mac sleeps anyway (lid closed on battery) or the network drops, it waits for GitHub and starts a new runner in a new VM instead of exiting, up to 20 times in a row. |
| `npm run ci:local -- status verify` | Reads the repository variable, the controller state and GitHub's runner status. Wait for the runner to be online and idle before selecting it. |
| `npm run ci:local -- mode verify local` | Checks that the local controller and its verified runner are ready, then sets `CI_RUNNER_MODE=local` for new runs. |
| `npm run ci:local -- mode verify hosted` | Selects GitHub-hosted verification for new runs. No local runner is required. |
| `npm run ci:local -- stop verify` | Drains the runner, removes its registration and deletes its VM. Ctrl+C in the controller's terminal also drains it. Switch to hosted first if you want new runs to start after the runner stops. |

`npm run ci:local -- --help` lists the rest.

## What it needs

- Lima 2.3 or later on a Mac with Virtualization.framework (`brew install lima`). `verify` alone needs only a Docker engine.
- A host `gh` login with administration access to the repository set as `origin`.
- The VMs have 8 CPUs and 12 GiB RAM, no host directory mounts or SSH-agent forwarding, and separate Linux Docker daemons. Nothing mounts that daemon's socket from the Mac or Docker Desktop.
- Within the VM, the Actions runner can control its Docker daemon and job containers. Use it for your own trusted workflows and contributors only: a pull request from a fork never runs here (see [Pull requests from forks](#pull-requests-from-forks)).
- Each registration takes one job. The controller removes its workspace, containers and volumes before registering the next runner. The host keeps the administrative `gh` credential and sends only a short-lived runner registration token through container stdin.

## How a local run behaves

The Mac's heavy lane is shared by registered jobs and by local browser, smoke and Worker test sessions (`app/scripts/heavy-lane.ts`). The controller takes it before the workflow's verification or deploy commands and holds it until the guest workload is gone. The job-start hook fails if it cannot get the heavy lane within 120 seconds, so finish other heavy test runs before starting a local Actions run.

In local mode the checks are one job, not several. On a pull request `PR gate` works out the scope and runs the checks itself. Before a deploy, Verify is the single job **All checks, on the local runner** (`.github/actions/verify-local`). One checkout and one install replace four or five, the runner image's own Node and browsers are used, and GitHub's npm cache is not.

The packages come from the runner's own cache. Before each job the verify controller makes sure the VM holds one tar of `node_modules` for `main`'s `package-lock.json` and `package.json`, made by a full `npm ci` in a container of the controller's own. A job whose lockfile and `package.json` (scripts aside) are the same unpacks it in a few seconds (`app/scripts/ci-install.ts`). Any other job, such as a pull request that changes a package or an override, installs in full. The job has the folder read-only. Because a job also holds the VM's Docker socket, the controller compares the tar with the hash it recorded on the Mac before every job and makes it again if it differs; if it cannot empty the folder it discards the VM and serves from a new one. A new lockfile on `main` costs one full install in the controller before the next job.

Restart the controller (`stop verify`, then `start verify`) after pulling a change to `app/scripts/ci-local.ts` or `ci/`: a running controller keeps the code it started with. The runner image tracks the repository's Node and the exact pinned Playwright smoke image. To refresh the runner, update its version and both download checksums in `ci/Dockerfile` together, then rerun `preflight`.

## Runner modes

The modes are `hosted` and `local`. An unset variable means `hosted`, and an invalid value fails runner selection. Two repository variables work independently:

| Variable | Local label | Scope |
|---|---|---|
| `CI_RUNNER_MODE` | `trip-ci-verify` | Everything on a pull request (scope, checks and `PR gate`; not [the test review](#the-test-reviews-runner)), the monthly look for new review models, Verify before a deploy, the verify-only artifact check and the full browser suite (every night, and by hand) |
| `DEPLOY_RUNNER_MODE` | `trip-ci-deploy` | The production Deploy job only |

For the deploy runner, use `deploy` in place of `verify` in `start`, `status`, `mode` and `stop`. This starts a separate VM and registration. The production job stays limited to eligible `main` runs with the production environment and the tested artifact. Start the deploy controller before merging, or the deploy waits queued. Setting `DEPLOY_RUNNER_MODE=hosted` (`npm run ci:local -- mode deploy hosted`) moves it to GitHub's runners. Do not shut down the Mac or force-stop the deploy VM with an active job: the controller drains that job first.

An offline matching runner leaves its job queued. After restoring the runner, keep the same mode to let that job run. To switch providers, select the other mode, cancel the superseded queued run, and start a fresh run. A GitHub rerun can retain the original run's routing configuration. Never cancel an active migration to switch runners.

After an unexpected controller exit, `stop` recovers the recorded VM and registration once GitHub reports no active job. The record is kept in `~/.local/state/trip-engine-ci` (or under `$XDG_STATE_HOME`), so it survives a restart of the Mac. If the controller is waiting on an unreachable VM, restore the Lima connection. If the VM has failed, check the GitHub run and resolve its job before removing the recorded VM and runner.

## The test review's runner

`test-review.yml` and `test-review-label.yml` always run on GitHub's runners, whatever `CI_RUNNER_MODE` says: a review is one request and no test run, and the paid key stays off the machine that runs pull requests' code. So the local runner needs nothing for them. A public repository pays nothing for those minutes; a private one spends a minute or two of its allowance on each pull request run. In the monthly `test-review-models.yml`, the job that holds the key does the same; the one that writes the issue follows `CI_RUNNER_MODE`.

To turn the review on, and what the model calls cost: [self-hosting.md](self-hosting.md#the-test-review).

## Trying a branch

To trial from a feature branch, open a regular pull request to exercise `PR gate`, and run `gh workflow run deploy.yml --ref <branch> -f verify_only=true` to exercise the smoke artifact upload, download and checksum verification. `verify_only` skips the production job even on `main` and uses a separate concurrency group.

Neither path runs the full browser suite, which has its own workflow. `browser-tests.yml` runs it every night where the repository variable `NIGHTLY_BROWSER_TESTS` is `true` (on the runner `CI_RUNNER_MODE` picks, and only when `main` has a commit since the last full run that finished), and `gh workflow run browser-tests.yml --ref <branch>` runs it by hand. A failing night opens the issue "The nightly browser tests failed" or adds to it (`app/scripts/nightly.ts`), from a second job, `report`: the job that runs the tests has a read-only token.

## Pull requests from forks

A pull request whose branch is in another repository runs every job on GitHub's hosted runners, whatever `CI_RUNNER_MODE` says. Your own branches, the nightly run, Verify before a deploy and the deploy itself follow the variables. Three layers keep a stranger's code off your machine:

1. **The workflows route it.** Every runner choice and per-mode condition in `pull-request.yml` and `verify.yml` carries the same fork rule (the expressions are in `pull-request.yml`'s header). `workflow-gate.test.ts` checks every one, and what each job picks for a fork's pull request and an own branch's. No workflow uses `pull_request_target`.
2. **GitHub holds an outside contributor's run until it is approved.** A pull request runs its own copy of the workflow files, so a fork could edit one to ask for `trip-ci-verify` by name. `.github/settings/actions.json` asks for approval for all external contributors (Settings, Actions, General, fork pull request workflows). `npm run github:apply` sets it and `npm run github:check` reads it. Read a fork's changes under `.github/`, `ci/` and `app/scripts/` before approving its run, and never approve one that asks for a `trip-ci-*` label.
3. **The runner refuses it anyway.** The job-start hook runs `ci/runner-guard.sh`, built into the runner image from your own checkout, before any step. The verify runner takes a push, the nightly run, Run workflow and this repository's own pull requests, and refuses a pull request from any other repository and every other event. The deploy runner takes only `main`'s Deploy job. A refusal stops the job outright: the hook kills the job's worker process before it returns (`ci/runner-hook.sh`), because a hook that only fails would still let the job's `if: always()` and `if: failure()` steps run next to the VM's Docker socket. The runner is ephemeral, so it takes no other job. `ci-local.test.ts` runs the hook under a stand-in worker and shows the `always()` step never runs.

`ci:local` goes ahead with `start`, `mode ... local` and every new registration on a private repository, or on a public one whose approval policy is `all_external_contributors`. Otherwise it refuses, and a running controller pauses and waits until the setting is there. On a private repository GitHub may refuse the approval setting; `github:apply` then says so. Run it again right after the repository is made public.

**If the repository is public, take your machine off pull requests entirely** (the maintainer's own copy does, decided 2026-12-29). The three layers above hold while a verify runner is registered, but the guard is code, and a hole in it would put a stranger's code next to the VM's Docker socket. Hosted runners cost nothing on a public repository. Set `CI_RUNNER_MODE` to `hosted` (`npm run ci:local -- mode verify hosted`) and stop the verify controller, so no runner with the `trip-ci-verify` label is registered. Keep the deploy runner if you want it: no pull request reaches it. To have the nightly browser run there too, set `NIGHTLY_BROWSER_TESTS` to `true` (Settings, Secrets and variables, Actions, Variables). A fork inherits no variables, so it runs none until you set it; GitHub also switches off a fork's scheduled workflows until you enable them in its Actions tab.
