#!/usr/bin/env bash
# PreToolUse hook on the Bash tool (roadmap V.12): only the maintainer starts or waives a paid test review, and only he
# approves a pending deployment. A session uses his own `gh` login, so GitHub cannot tell the two apart.
# Settings: .claude/settings.json → hooks.PreToolUse (matcher "Bash"). The reading of the command is in
# paid-review-guard.py, which says what is refused. Safe to run by hand:
#   echo '{"tool_input":{"command":"gh pr edit 1 --add-label test-review"}}' | .claude/hooks/paid-review-guard.sh
#
#   exit 0  allowed
#   exit 2  refused: stderr goes back to Claude
#
# When it cannot read the command properly (no python3, unreadable input, a fault in the script): unlike the other hooks
# it does not let everything through, because it is a guard. It refuses any call whose text holds `gh` and one of the
# names below, reads and removals included, and passes everything else quietly.
#
# What it cannot catch: a script or program that runs gh or calls GitHub itself (curl, an SDK), a command built at run
# time (a label name read from a file, text piped into a shell), a GraphQL query or a `--body-file`-like input read
# from a file, a `gh alias`, or a label put on in a browser. It stops a session doing this by habit. It is not a
# security boundary.
set -u
input=$(cat 2>/dev/null || true)
dir=$(cd "$(dirname "$0")" 2>/dev/null && pwd)

what=""
status=1
if command -v python3 >/dev/null 2>&1; then
  what=$(printf '%s' "$input" | python3 -I "$dir/paid-review-guard.py" 2>/dev/null)
  status=$?
fi

case "$status" in
  0) exit 0 ;;
  10) ;;
  *)
    # The crude reading, with bash alone.
    [[ "$input" =~ (^|[^[:alnum:]_-])gh([^[:alnum:]_-]|$) ]] || exit 0
    [[ "$input" =~ test-review|pending_deployments|addLabelsToLabelable|approveDeployments ]] || exit 0
    what="run a gh command that names the paid test review or a deployment approval, and it could not be read properly (python3 missing, or a fault in the hook)" ;;
esac

{
  echo "paid-review-guard: refused. This would $what."
  echo "Only the maintainer starts or waives a paid test review, and only he approves a deployment. Ask him to do it:"
  echo "  the label: on github.com, open the pull request, then Labels, then test-review (or test-review-waived);"
  echo "  a deployment: on github.com, Actions, open the waiting run, then Review deployments."
  echo "How to fix a command that does neither: to read or remove, use gh pr view, gh api with no fields (a GET), or --remove-label."
  echo "To write about these names (a commit message, a pull request body, a comment), put the text in a file with the Write tool"
  echo "and pass --body-file or git commit -F. To add another label, write its name literally (--add-label fix, or -f 'labels[]=fix')."
} >&2
exit 2
