#!/usr/bin/env bash
# Which jobs a runner on this Mac takes (roadmap O.18). The job-start hook runs it before any step of the job.
#
# It is built into the runner image from the Mac's own checkout (app/scripts/ci-local.ts, build), so no workflow file
# and no pull request can change it. The workflows already send a fork's pull request to GitHub's runners
# (pull-request.yml, verify.yml), but a pull request runs its own copy of those files: a fork could edit one to ask for
# this runner by its label. This guard is what refuses it, whatever the workflow says.
#
#   trip-ci-deploy  only the production Deploy job of deploy.yml on main, from a push or "Run workflow"
#   trip-ci-verify  a push, the nightly run, "Run workflow", and a pull request whose branch is in this repository;
#                   never a pull request from a fork, and no other event
#
# GitHub sets the GITHUB_* variables and the event file for the job; a workflow cannot overwrite them.
# app/scripts/ci-local.test.ts runs this file against each case.
set -euo pipefail

refuse() {
    echo "$1" >&2
    exit 1
}
lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

: "${RUNNER_REPO:?}" "${RUNNER_LABEL:?}"
event="${GITHUB_EVENT_NAME:-}"

case "$RUNNER_LABEL" in
    trip-ci-deploy)
        # GitHub also enforces the production environment's main-only branch policy.
        if [[ "${GITHUB_REF:-}" != refs/heads/main || "${GITHUB_JOB:-}" != deploy ||
              "${GITHUB_WORKFLOW_REF:-}" != "$RUNNER_REPO/.github/workflows/deploy.yml@refs/heads/main" ||
              ( "$event" != push && "$event" != workflow_dispatch ) ]]; then
            refuse 'The local deployment runner accepts only the production Deploy job from main.'
        fi
        ;;
    trip-ci-verify)
        case "$event" in
            push | schedule | workflow_dispatch) ;;
            pull_request)
                head=$(jq -r '.pull_request.head.repo.full_name // ""' "${GITHUB_EVENT_PATH:-/dev/null}" 2>/dev/null) || head=""
                if [[ -z "$head" || "$(lower "$head")" != "$(lower "$RUNNER_REPO")" ]]; then
                    refuse "A pull request from another repository (${head:-unknown}) runs on GitHub's own runners, never on this Mac. The workflows route it there; this one asked for the local runner anyway."
                fi
                ;;
            *) refuse "The local runner does not take ${event:-unnamed} jobs: only a push, the nightly run, Run workflow and this repository's own pull requests." ;;
        esac
        ;;
    *) refuse "Unknown runner label '$RUNNER_LABEL'." ;;
esac
