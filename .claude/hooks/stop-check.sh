#!/usr/bin/env bash
# Stop hook (roadmap 1.2): when this session changed files under app/, run the typecheck and the unit tests that
# import the changed files, before Claude stops. Settings: .claude/settings.json → hooks.Stop.
#
# Only the `unit` Vitest project, never the Worker (`worker`, `trip-db`) projects: those take the host-wide heavy lane
# (app/scripts/heavy-lane.ts) and would wait, up to this hook's time limit, behind another checkout's browser run. A hook
# that runs at every stop must not wait. It says when Worker tests were left out; they are run on purpose before a commit.
#
#   exit 0  nothing to check, or everything passed
#   exit 2  a check failed: stderr goes back to Claude, which keeps working (Claude Code hooks docs, "Stop")
#
# Related browser journeys (roadmap T.10) are named, never run: when a changed page file selects journeys that `npm run e2e:related`
# has not run for it, the hook prints which and the command (scripts/related.ts --hook). Its exit code is unchanged.
#
# Safe to run by hand: .claude/hooks/stop-check.sh < /dev/null
# Environment: APP_STOP_CHECK=off skips it. TRIP_CONTENT_ROOT points the plan-reading tests at a plan folder; with
# neither it nor fixtures/trips/index.json present, only the typecheck runs (the tests would fail for a missing plan, not a bug).
set -u

input=$(cat 2>/dev/null || true)
# Claude Code is already continuing because of this hook's last block: let it stop rather than loop on a condition
# that may never clear (the harness also caps consecutive blocks at 8).
case "$input" in *'"stop_hook_active":true'* | *'"stop_hook_active": true'*) exit 0 ;; esac
[ "${APP_STOP_CHECK:-}" = "off" ] && exit 0

root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$root" || exit 0

# Files under app/ that differ from HEAD (staged, unstaged, untracked), without the build output.
changed=$( { git diff --name-only HEAD -- app 2>/dev/null; git ls-files --others --exclude-standard -- app 2>/dev/null; } | sort -u)
[ -z "$changed" ] && exit 0

if [ ! -d app/node_modules ]; then
  echo "stop-check: skipped, app/node_modules is missing. Run 'cd app && npm ci' to switch the check on." >&2
  exit 0
fi

fail() {
  {
    echo "stop-check FAILED: $1"
    echo "$2" | tail -40
    echo
    echo "How to fix: from app/, run '$3', fix what it reports, and run it again until it passes."
    echo "(To skip this check for one session: APP_STOP_CHECK=off.)"
  } >&2
  exit 2
}

# No npm on this machine: nothing can be checked, and a hook must not fail for a missing tool.
command -v npm >/dev/null 2>&1 || exit 0

cd app || exit 0

# Browser journeys related to the changed pages (roadmap T.10): a message only, never a run. A browser run inside a hook would
# hold the heavy lane. scripts/related.ts --hook reads files and prints one line when journeys are related and were not run
# (`npm run e2e:related` leaves a marker of what it ran for). It never fails the hook.
related_note() {
  rel=$(echo "$changed" | sed 's#^app/##' | grep -E '^(src|e2e)/' || true)
  [ -z "$rel" ] && return 0
  # shellcheck disable=SC2086
  npx --no-install tsx scripts/related.ts --hook $rel || true
}

out=$(npm run --silent typecheck 2>&1) || fail "the typecheck found errors." "$out" "npm run typecheck"

# Test files and source files that changed, relative to app/. Vitest's `related` runs every test that imports them.
files=$(echo "$changed" | sed 's#^app/##' | grep -E '^(src|worker|scripts)/.*\.(ts|tsx)$' || true)
if [ -z "$files" ]; then
  echo "stop-check: typecheck passed; no changed source file has tests to run." >&2
  related_note
  exit 0
fi

if [ -z "${TRIP_CONTENT_ROOT:-}" ] && [ ! -f ../fixtures/trips/index.json ]; then
  echo "stop-check: typecheck passed. Related tests skipped: no plan to read. Set TRIP_CONTENT_ROOT to a plan folder (or wait for fixtures/trips) to run them." >&2
  related_note
  exit 0
fi

# shellcheck disable=SC2086
out=$(npx vitest related --run --passWithNoTests --project unit $files 2>&1) || fail "unit tests related to the changed files failed." "$out" "npx vitest related --run --project unit $(echo $files | tr '\n' ' ')"
echo "stop-check: typecheck and related unit tests passed." >&2
# shellcheck disable=SC2086
echo "stop-check: Worker tests related to these files, if any, were not run (they wait for the heavy lane). Before committing: npx vitest related --run --maxWorkers=2 $(echo $files | tr '\n' ' ')" >&2
related_note
exit 0
