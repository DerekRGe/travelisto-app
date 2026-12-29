---
name: record-decision
description: Record something the maintainer decided in docs/decisions.md and update every doc it affects. Use whenever the maintainer decides, confirms, reverses or rules something out about the engine, even in passing.
---

# Record a decision

1. Add an entry at the top of `docs/decisions.md` under today's date (ISO; add the heading if missing). One bullet: the decision in bold, then the reason in the maintainer's terms; write "the maintainer", never a person's name (`npm run trip-neutral` scans this file). If it replaces an earlier entry, say which; do not edit the old one.
2. Find everything it changes: `grep -rn` the key terms across `docs/`, `AGENTS.md`, `CLAUDE.md`, `README.md` and `.claude/skills/`. Update each place so no doc contradicts the decision.
3. If it answers an open question kept outside this repository (in private notes), say so in your report so it can be struck.
4. If it adds, removes or reorders work, edit `docs/roadmap.md`.
5. Commit the decision and its doc updates together.

Record only what the maintainer decided. A choice you made yourself goes in the pull request description, not here.
