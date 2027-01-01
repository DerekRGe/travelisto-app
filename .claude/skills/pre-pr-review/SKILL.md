---
name: pre-pr-review
description: Have a second model (Codex) review the batch branch on this machine before its pull request is opened, fix what it finds, and post the review as the pull request's first comment. Use at the end of a batch, before `gh pr create`, or when the maintainer asks for a review of a branch.
---

# Review before the pull request

A review that arrives after the pull request is open costs a second pipeline run for its fixes (five times between 2026-12-08 and 2026-12-10). So the review happens here, on the branch, before anything is pushed (decided 2026-12-11, `docs/decisions.md`).

1. **Be ready.** Every task of the batch is committed, and typecheck, lint and the related tests exit 0. Fetch `origin/main` and merge it in if the branch is behind.
2. **Run the review**, from the repo root, in the background (it takes some minutes), with the instructions below as the prompt:
   `codex exec --sandbox read-only -o <scratch>/review.md - < .claude/skills/pre-pr-review/instructions.md`
   (`codex review --base` takes no instructions of its own, so the review runs through `exec`, read-only; the answer is the file `-o` names.)
   If `codex` is not installed or not signed in, say so and review with `/code-review` instead; do not skip the review.
3. **Judge each finding yourself.** Read the code it points at. A finding is real when you can name the input or state that goes wrong. Fix every real BLOCKER and SHOULD-FIX, each with a regression test in the cheapest layer, one commit per group of related fixes. Note a LOW-RISK item in the pull request or fix it if it is one line. Say why for any finding you reject.
4. **Run the checks again** for what the fixes touched, then open the pull request: the template filled in, and `npm run pr:check` passing (`CONTRIBUTING.md` -> Names).
5. **Post the review as the pull request's first comment**, in the shape `CONTRIBUTING.md` -> Names -> The review comment gives, and no other: the heading `## Pre-PR review: passed` (or `open findings`) as it stands after your fixes, the reviewer and its rounds, a table of each finding with what was done about it, and the checks you ran. It starts with the line `<!-- pr-reviewer:done -->`: the maintainer's review bot looks for that marker and does not review the pull request a second time.
6. **A pull request that changes tests waits for the Test review status** (roadmap V.12, V.15). This applies while the repository variable `TEST_REVIEW_PROVIDER` is set and not `off` (`gh variable list`). With `TEST_REVIEW_DAILY` above 0, the paid review of the maintainer's own pull request starts by itself when its checks are green: do not ask him for a label. Push only finished work, since a pull request gets two paid reviews.
   - A blocker: fix it and push, and the next review starts by itself. Fix a `should-fix` in the next batch when the review passed; a push for it alone spends the second review.
   - The day is full: re-run the pull request's checks after 00:00 UTC, or ask him for the `test-review` label.
   - Two reviews used, or you think a blocker is wrong: tell him why and ask for his decision.
   - `TEST_REVIEW_DAILY` unset or 0: ask him for the `test-review` label when no more pushes are to come.

   Never put `test-review` or `test-review-waived` on yourself (a hook refuses both), and never raise the limits yourself. Do not merge before the status on the head commit has passed or been waived, even when every other check passes.

A docs-only batch needs no review.
