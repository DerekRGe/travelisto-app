#!/usr/bin/env bash
# PreToolUse hook on the Agent tool: an agent's model is chosen on purpose (decided 2026-12-11, docs/decisions.md).
# Settings: .claude/settings.json → hooks.PreToolUse (matcher "Agent"). Safe to run by hand:
#   echo '{"tool_input":{"subagent_type":"general-purpose","prompt":"x"}}' | .claude/hooks/agent-model.sh
#
# A general agent must name its model, or be a `task-builder` (.claude/agents/task-builder.md, which runs on Sonnet).
# Opus or Fable for any agent needs a line in the prompt that starts "Why Opus:" and gives the reason. Agent types that
# bring their own model (Explore, web-fetch, a fork and the like) pass untouched.
#
#   exit 0  allowed (also when the input cannot be read: this hook never blocks for its own failure)
#   exit 2  refused: stderr goes back to Claude, which fixes the call and sends it again
set -u
input=$(cat 2>/dev/null || true)
command -v python3 >/dev/null 2>&1 || exit 0

verdict=$(printf '%s' "$input" | python3 -c '
import json, re, sys
try:
    call = json.load(sys.stdin).get("tool_input") or {}
except Exception:
    sys.exit(0)
kind = (call.get("subagent_type") or "").strip()
model = (call.get("model") or "").strip().lower()
prompt = call.get("prompt") or ""
general = kind in ("", "general-purpose", "claude")
if general and not model:
    print("no-model")
elif (model.startswith("opus") or model.startswith("fable")) and kind != "fork" and not re.search(r"^\s*Why Opus:\s*\S", prompt, re.M | re.I):
    print("no-reason")
' 2>/dev/null)

case "$verdict" in
  no-model)
    {
      echo "agent-model: this Agent call names no model, so it would run on the session's model."
      echo "How to fix: for building, set subagent_type to \"task-builder\" (Sonnet, with this repo's working rules). Otherwise set model:"
      echo "\"haiku\" for a lookup or a page fetch, \"sonnet\" for a task with a clear done-when in one area, \"opus\" only for work that"
      echo "reshapes shared structure or is high-stakes (then add a line \"Why Opus: <reason>\" to the prompt)."
    } >&2
    exit 2 ;;
  no-reason)
    {
      echo "agent-model: this Agent call asks for Opus or Fable without saying why."
      echo "How to fix: use \"sonnet\" if the task has a clear done-when in one area. If it reshapes shared structure or is high-stakes,"
      echo "keep the model and add a line to the prompt that starts \"Why Opus:\" and gives the reason in a few words."
    } >&2
    exit 2 ;;
esac
exit 0
