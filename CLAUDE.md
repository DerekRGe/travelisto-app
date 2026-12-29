@AGENTS.md

# Claude Code specifics

The project's rules, map and conventions are in `AGENTS.md`, imported above. This file adds only what belongs to Claude Code. The maintainer's personal workflow lives in `CLAUDE.local.md` (git-ignored); if it is absent, you are on another machine and need nothing from it.

- Hooks (`.claude/hooks/`, wired in `.claude/settings.json`) each pass quietly when a tool they use is missing (CodeGraph, nvm, python3, `app/node_modules`). The SessionStart hook says whether CodeGraph can be used in this tree and puts the Node of `app/.nvmrc` on the session's PATH when nvm holds it.
- An Agent call names its model (`.claude/hooks/agent-model.sh`): building agents are `task-builder` (`.claude/agents/`, Sonnet); Opus needs a `Why Opus:` line in the prompt.
- Skills are in `.claude/skills/`; each says when to use it. Agents building in a worktree run `codegraph init -y` there first when CodeGraph is installed.
- A change under `.claude/` is checked by `app/scripts/claude-config.test.ts`.
