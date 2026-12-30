Review this branch's changes as a careful second reviewer: what `git diff origin/main...HEAD` shows, with `git log origin/main..HEAD` for the intent of each commit. Read the files around a change before judging it. Do not change any file.

Check: correctness and edge cases, error handling, races between concurrent requests, security (secrets, injection, sign-in and membership checks, one trip's data reaching another trip), performance on large inputs, breaking changes to interfaces, schemas and migrations, missing or weak tests, and consistency with the surrounding code. Read AGENTS.md first: its "Rules with no exceptions" and its conventions are part of what you check. For each behaviour the change alters or removes, look in `app/e2e/` and beside the changed code for a test that still asserts the old behaviour, or that can no longer fail because what it looks for is gone: report it as SHOULD-FIX with the test's `file:line`. For each changed or new behaviour, ask which small, plausible break in the source every test would still pass, and report the ones that matter (access, money, data loss, a message that would be untrue) with the test that should have failed. Do not report style points a linter would catch.

Every finding gives `file:line`, what is wrong, the input or state that makes it go wrong, a suggested fix, and one severity:
- BLOCKER: a bug, a security hole, data loss or a breaking change.
- SHOULD-FIX: wrong in a case that will happen, or an untested risky path.
- LOW-RISK: worth knowing, safe to merge without.
Do not inflate severity. If unsure, mark it LOW-RISK and say why.

Answer in this format and nothing else:

## Review: <one of: READY TO MERGE | MERGE OK, LOW RISK | FIX BEFORE MERGE | BLOCKED>
**Summary:** two or three sentences on what the change does and the overall assessment.
**Recommended path forward:** one to three sentences.

### Blockers
### Should fix
### Low-risk notes
(Leave out an empty section.)
