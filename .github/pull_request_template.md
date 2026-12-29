## What and why

<!-- What this changes and why, in a few sentences. Link the issue or roadmap item it closes. -->

## Fix or feature

<!-- Put exactly one label on this pull request: `fix` or `feature` (CONTRIBUTING.md). A fix makes something work as meant, with no new screen, layout or flow. Anything else, and any unclear case, is a feature, and a feature that changes app/src/ ships behind a `useSwitch(` switch. -->

- [ ] Fix (label `fix`)
- [ ] Feature (label `feature`; gated by a switch where it changes a page or component)

## AI used

<!-- Say so either way; it is read the same. Tick every model family that wrote or changed any of it, or None, or Unknown: the test review picks a reviewer from another family. A tool such as Copilot hosts several: tick the model's family. -->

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

<!-- The review contract: fill every row; "none" is an answer, blank is not. -->

## Tests weakened:

<!-- Only when this pull request removes an `expect` or a test, deletes a test file or loosens a matcher (`toBe`/`toEqual` to `toBeTruthy`, `toBeDefined`, `toContain`, `toBeGreaterThan(0)`): the `PR gate` fails without it. One line per file, the path then why, for example:
- app/src/lib/spend.test.ts: dropped the expect on the old rounding, which the new split no longer does (covered by the three-way case)
Otherwise delete this section. -->

## Review contract

| Dimension | Answer |
|---|---|
| Intent: the finding or roadmap item, and what a person now sees | |
| Scope: change map; why each sensitive file (auth, membership, queue, migrations, workflows) was touched | |
| Correctness: the regression that failed before and passes now | |
| Regression risk: callers, roles, stores, offline and upgrade states it reaches | |
| Recovery: what a revert cannot undo; migration compatibility; compensation | |
| Detection: the registered log event and what a person sees on failure | |

## Review

- [ ] Someone or something other than the author read the diff and the command results (not the author's summary). Its findings are fixed or answered below. The maintainer merges.
