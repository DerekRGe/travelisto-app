#!/usr/bin/env bash
set -euo pipefail

# A refused job must not run at all. A job-start hook that only exits non-zero is not enough: the Actions runner adds the
# hook to the job as one more step before the others (actions/runner JobExtension), so its failure fails the job but the
# job's `if: always()` and `if: failure()` steps still run, here, next to the guest's Docker socket. So on a refusal the
# hook kills the job's worker process (Runner.Worker, the process that runs this hook and every step after it) before it
# returns: no later step can start. The listener reports the job failed, and since the runner is ephemeral
# (ci/runner-entry.sh: config.sh --ephemeral) it takes no other job; the container, and the runner, end with it.
# app/scripts/ci-local.test.ts runs this file under a stand-in worker that has an always() step after the hook.
stop_job() {
    local pid=$$ args
    while [[ "$pid" =~ ^[0-9]+$ && "$pid" -gt 1 ]]; do
        args=$(ps -o args= -p "$pid" 2>/dev/null) || break
        if [[ "$args" =~ (^|/)Runner\.Worker( |$) ]]; then
            kill -KILL "$pid"
            return 0
        fi
        pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ') || break
    done
    # Not found among this hook's parents: fail closed, and stop every runner process in the container.
    echo 'The job guard found no worker process above it; stopping every runner process instead.' >&2
    pkill -KILL -f '(^|/)Runner\.(Worker|Listener)( |$)' || true
}

# Refuse any job this runner must not take: a fork's pull request, or anything but main's Deploy job on the deployment
# runner (ci/runner-guard.sh, roadmap O.18). GitHub enforces the production environment as well.
if ! trip-ci-job-guard; then
    stop_job
    exit 1
fi

# The host takes the existing heavy lane using a host PID before releasing this job. Neither lock nor PID crosses the VM.
# Bound the wait so a vanished supervisor cannot leave a job stuck in its pre-job hook indefinitely.
touch /run/trip-ci/request
for _ in {1..120}; do
    if [[ -f /run/trip-ci/lease ]]; then exit 0; fi
    sleep 1
done
echo 'The local CI supervisor did not grant the heavy lane. Finish the current heavy run and retry this job.' >&2
exit 1
