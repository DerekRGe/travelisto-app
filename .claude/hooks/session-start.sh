#!/usr/bin/env bash
# SessionStart hook: puts the Node of app/.nvmrc on this session's PATH, and tells Claude whether CodeGraph can be used
# in this working tree, and how to set it up if not.
# Its output goes into the session's context. It never fails the session start, never indexes and never installs.
# Settings: .claude/settings.json → hooks.SessionStart. Safe to run by hand: .claude/hooks/session-start.sh < /dev/null
#
# Cases: the CLI is missing (use Read and Grep; how to install) · this tree is an agent worktree with no index of its
# own (codegraph would answer from the main checkout's index, another branch's code) · the main checkout is not
# indexed (indexing is the developer's choice) · ready.
set -u
cat >/dev/null 2>&1 || true

tree=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0

# Node: app/ needs the version in app/.nvmrc. When the shell's default is another one and nvm holds the right one, put
# it first on PATH for this session's Bash calls (Claude Code runs the lines in $CLAUDE_ENV_FILE before each command),
# so no command has to switch versions itself. Says so either way; does nothing when the versions already match.
want=$(cat "$tree/app/.nvmrc" 2>/dev/null | tr -d '[:space:]v')
if [ -n "$want" ] && [ "$(node --version 2>/dev/null)" != "v$want" ]; then
  bin="${NVM_DIR:-$HOME/.nvm}/versions/node/v$want/bin"
  if [ -x "$bin/node" ] && [ -n "${CLAUDE_ENV_FILE:-}" ]; then
    printf 'export PATH=%q:"$PATH"\n' "$bin" >> "$CLAUDE_ENV_FILE"
    echo "Node: this session's Bash calls use Node $want (app/.nvmrc); no command needs to set PATH or source nvm. An agent in a worktree checks 'node -v' once and, if it differs, starts its npm, npx and node commands with PATH=$bin:\$PATH."
  elif [ -x "$bin/node" ]; then
    echo "Node: the default is $(node --version 2>/dev/null), and app/ needs $want. Start npm, npx and node commands with PATH=$bin:\$PATH."
  elif [ -d "${NVM_DIR:-$HOME/.nvm}" ]; then
    echo "Node: app/ needs $want and it is not installed under nvm. Install it ('nvm install $want') before running anything in app/."
  else
    echo "Node: app/ needs $want (app/.nvmrc); this machine's node is $(node --version 2>/dev/null || echo 'not installed'). Use that version for anything in app/."
  fi
fi

if ! command -v codegraph >/dev/null 2>&1; then
  echo "CodeGraph: not installed on this machine, so the codegraph MCP server in .mcp.json cannot start. Use Read and Grep. Setup is optional (README.md → Developer setup); mention it to the developer once."
  exit 0
fi

main=$(git -C "$tree" worktree list --porcelain 2>/dev/null | sed -n '1s/^worktree //p')
if [ ! -d "$tree/.codegraph" ]; then
  if [ -n "$main" ] && [ "$tree" != "$main" ]; then
    echo "CodeGraph: this worktree ($tree) has no index of its own, and the nearest one belongs to the main checkout, which shows another branch's code. Before using CodeGraph here run 'codegraph init -y' at $tree (about 4 seconds), then pass projectPath=\"$tree\" to codegraph_explore. Until then use Read and Grep."
  else
    echo "CodeGraph: installed, but this repo has no index. Use Read and Grep. Indexing is the developer's choice: 'codegraph init -y' at $tree."
  fi
  exit 0
fi

echo "CodeGraph: ready for $tree. Use codegraph_explore (load it with ToolSearch if it is deferred; if it is not listed at all, run 'codegraph explore \"<query>\"' in the shell) before Read and Grep."
exit 0
