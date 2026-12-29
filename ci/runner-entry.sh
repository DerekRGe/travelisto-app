#!/usr/bin/env bash
set -euo pipefail

: "${RUNNER_ROOT:?runner workspace mount missing}"
cd "$RUNNER_ROOT"
cp -a /opt/actions-runner/. .

if [ "${1:-}" = probe ]; then
    # The pinned Actions runner rejects the Docker cgroup v1 path in ContainerOperationProvider.
    printf 'Runner cgroup: '
    cat /proc/1/cgroup
    if grep -qi ':/docker/' /proc/1/cgroup; then
        echo 'The Actions runner rejects Docker job containers with this cgroup layout.' >&2
        exit 1
    fi
    # The package cache is mounted read-only (app/scripts/ci-local.ts, runnerContainer): a job must not be able to change it.
    test -d /opt/trip-ci-npm
    if touch /opt/trip-ci-npm/.probe 2>/dev/null; then
        echo 'The package cache is writable from the runner container.' >&2
        exit 1
    fi
    echo 'Package cache: mounted, and not writable from here.'
    # Exercise the stock Actions job-container mount layout against the VM's daemon.
    mkdir -p _work/_temp _work/_actions _work/_tool
    printf 'workspace\n' > _work/by-runner
    docker run --rm \
        --mount "type=bind,source=$RUNNER_ROOT/_work,target=/__w" \
        --mount "type=bind,source=$RUNNER_ROOT/externals,target=/__e,readonly" \
        --mount "type=bind,source=$RUNNER_ROOT/_work/_temp,target=/__w/_temp" \
        --mount "type=bind,source=$RUNNER_ROOT/_work/_actions,target=/__w/_actions" \
        --mount "type=bind,source=$RUNNER_ROOT/_work/_tool,target=/__w/_tool" \
        "$SMOKE_IMAGE" bash -euc '
            grep -qx workspace /__w/by-runner
            /__e/node24/bin/node -e "process.exit(0)"
            printf "job container\n" > /__w/_temp/by-job
        '
    grep -qx 'job container' _work/_temp/by-job
    exec ./bin/Runner.Listener --version
fi

# The host writes a short-lived registration token over exec stdin. The file is in tmpfs, never in Docker env or logs.
for _ in {1..60}; do
    [ ! -f /run/trip-ci/token ] || break
    sleep 1
done
token=$(cat /run/trip-ci/token)
rm /run/trip-ci/token
ACTIONS_RUNNER_INPUT_TOKEN="$token" ./config.sh --unattended --ephemeral --disableupdate --no-default-labels \
    --url "https://github.com/$RUNNER_REPO" --name "$RUNNER_NAME" --labels "$RUNNER_LABEL" --work _work
unset token
exec ./run.sh
