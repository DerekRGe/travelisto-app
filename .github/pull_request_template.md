<!--
Title: a plain sentence saying what changed, up to 72 characters. No task id and no prefix such as `feat:`.
Branch: fix/short-name or feature/short-name. Label: exactly one of `fix` and `feature`.
CONTRIBUTING.md ("Names") has the rules. From app/, `npm run pr:check` tries them before you open this.
-->

## What and why

<!-- What this changes and why, in a few sentences. Name the issue (`Fixes #12`) or the roadmap task here, not in the title. -->

## AI used

<!-- Say so either way; it is read the same. Tick every model family that wrote or changed any of it, or None, or Unknown: the test review picks a reviewer from another family. A tool such as Copilot hosts several: tick the model's family. The `PR gate` fails with no box ticked. -->

- [ ] Anthropic
- [ ] OpenAI
- [ ] Google
- [ ] xAI
- [ ] Other
- [ ] None
- [ ] Unknown

Which tool, and what you checked yourself:

## Checks

- [ ] `npm run typecheck`, `npm run lint` and `npx vitest related <files> --run` pass (from `app/`)
- [ ] `npm run docs-drift` passes if a doc, a setting or a script changed
- [ ] No secret, personal data, domain or real trip's details in the diff
- [ ] If the interface changes: screenshots of each changed page at phone width (390px) and laptop width, light and dark, are attached (CONTRIBUTING.md, "Changing the interface")
- [ ] Someone or something other than the author read the diff. Its findings are fixed or answered in the first comment

## Left out

<!-- What you noticed and did not do, and any limit a reader should know. "Nothing" is an answer. -->

## Tests weakened:

<!-- Delete this section unless this pull request removes an `expect` or a test, deletes a test file or loosens a matcher (`toBe`/`toEqual` to `toBeTruthy`, `toBeDefined`, `toContain`, `toBeGreaterThan(0)`): the `PR gate` then fails without it. One line per file, the path then why, for example:
- app/src/lib/spend.test.ts: dropped the expect on the old rounding, which the new split no longer does (covered by the three-way case)
-->

## Review contract

<!-- Delete this section unless the change touches sign-in, membership, the write queue, a migration, a trip's stored data or a workflow. Then fill every row; "none" is an answer, blank is not. -->

| Dimension | Answer |
|---|---|
| Scope: why each sensitive file was touched | |
| Correctness: the regression that failed before and passes now | |
| Regression risk: callers, roles, stores, offline and upgrade states it reaches | |
| Recovery: what a revert cannot undo; migration compatibility; compensation | |
| Detection: the registered log event and what a person sees on failure | |
