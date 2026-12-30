# Roadmap

_The work, in order. An agent takes the first unticked task of the current phase (`/next-task`), meets its done-when, shows the evidence, ticks it here and opens a pull request._

_Finished tasks are not in this file. Each phase's ticked tasks are in `roadmap-done/phase-<id>.md` with their full text (for example [roadmap-done/phase-3.md](roadmap-done/phase-3.md); the reviews R.1 to R.6 use `phase-R.md`). When a task number such as 3.16 or H.9 is not in this file, look it up there. A task is ticked here while its batch is open; the batch's pull request moves its ticked tasks to the done file in its last commit (decided 2026-12-07, `decisions.md`)._

_Some tasks, finished ones included, cite files under `docs/evidence/`, `docs/reports/` and `trials/`, and notes such as `open-questions.md` or `phase-5-scope.md`. They are no longer in this repository; they are in the maintainer's private repositories. So are the pull requests and issues cited by number up to the first public release (O.23). Nothing here depends on reading them. Finished tasks keep their text but for names: people and real trips were taken out on 2026-12-29 (O.16)._

**Phase Q (re-audit remediation before imports) is done (2026-12-06).** All 21 findings and the two coverage items from `reports/repository-audit-addendum-2026-12-06.md` are fixed and independently reviewed (`docs/evidence/Q.17/review.md`, pull request #46), and the deployed check's items are closed on the deployed engine: Q.18 (a page load makes fewer counted requests, #47; the zone's rule is unchanged), Q.19 (the test trip's plan imported and published), Q.23 (notifications on, one test notification received). Phase Q's gate on phase 6 is met. The same day Cloudflare Access came off the engine, so invited people can sign in (`decisions.md`). **Current work (2026-12-31): phase E** (changing a day on the day itself), which the maintainer put ahead of what is left of phase G (the assistant on ChatGPT or Gemini). Phase A is closed. Phase T waits for a week of green nights, and phase V for two weeks of mutation scores. What is left of phase 5 is a finished translation run (5.4), a cloud run of the video fallbacks (5.10) and a native speaker's reading of the Spanish (5.14). H.14b waits on other projects, at the end of this file. Phase U and phase D retain their existing scope and gates before phase 6; 6.1 still waits for the first trip it imports to end.

Open items carried along: `open-questions.md` (the maintainer's steps, and what is still to verify on the deployed engine) and the "left from" lines 3.16 and 4.5 below. Neither blocks phase 5 or H (decided 2026-12-04): fold a 3.16 or 4.5 item into a batch when that batch touches the same code (4.5's form fixes went with 5.5; 3.16's expense dialogs go with H.10), and do the rest as one small batch at the end of phase 5. 4.5's first real trip on the deployed engine needs the maintainer to attach a hostname: ask him when a task first needs the deployed engine.

Estimates are for focused work with Claude Code doing most of the building: about 10 to 14 weeks in total, plus 2 to 3 weeks for phase H (added 2026-12-04). They are estimates, not commitments.

Fixed dates: a live trip's earlier per-trip app is not touched before that trip ends. Nothing here depends on that app changing.

The selectable CI runner trial uses a separate feature branch. Its criteria are in the maintainer's private notes (`ci-runner-research-2026-12-06.md`).

## Phase 0. Trials (a few days)

All 5 tasks are finished. Their text, and the phase's working notes, are in [roadmap-done/phase-0.md](roadmap-done/phase-0.md).

## Phase 1. Engine (2–3 weeks)

All 9 tasks are finished. Their text, and the phase's working notes, are in [roadmap-done/phase-1.md](roadmap-done/phase-1.md).

- Done when: the same deploy serves two test trips at two hostnames with different settings, themes and data, and the isolation check passes.
- Met on 2026-12-04: the deployed engine serves two test trips at two hostnames behind Access, with different names, time zones, currencies, looks and data; isolation is proved by Worker tests on real Durable Objects and by the browser journey `e2e/trip-isolation.spec.ts`.

## Phase 2. Accounts and portal (2–3 weeks)

All 7 tasks are finished. Their text is in [roadmap-done/phase-2.md](roadmap-done/phase-2.md).

- Done when: a browser journey covers invite → accept → sees only that trip in the right role, and a Worker test shows an account without `trips.create` is refused at `POST /trips`.
- Met in tests on 2026-12-04 (`e2e/invitations.spec.ts`, `worker/accounts.test.ts`). Confirmed on the deployed engine on 2026-12-04: The maintainer accepted both test-trip invitations with emailed codes, the second address recognised the session from the first without a new code, and he holds `platform.admin` and `trips.create`. Cloudflare Access is still in front of the engine Worker until the maintainer says to remove it (`open-questions.md`).

## Phase 3. The plan in the database (3–4 weeks)

All 16 tasks are finished. Their text is in [roadmap-done/phase-3.md](roadmap-done/phase-3.md).

- Done when: an imported copy of an earlier per-trip app's plan renders the same as that app on the main pages, and a plan edit is visible after publish with no deploy.
- Met for the plan on 2026-12-04, in a local rehearsal: an earlier per-trip app's plan folder was imported into a local engine trip (settings written from the old app's code), passed the engine's check and published with the same counts. The served content, pages, private and followers' files equal what that app's own content build produces from that folder, apart from the traveler list, which now comes from accounts. Fifteen main traveler and follower pages rendered at phone width with no errors; an edit showed after publish and a roll back restored it, with no restart or rebuild. Not compared: the live app itself (the reference was a local build of the same plan), database rows, files, and side-by-side screenshots with the old app; those are phase 6's check. Nothing of the real plan is in this repo: the working files are outside it.

## Phase 4. Create a trip (1–2 weeks)

5 finished tasks are in [roadmap-done/phase-4.md](roadmap-done/phase-4.md).

- Done when: a new trip goes from the portal to a working, themed trip address without a deploy, with one dashboard step: attaching the hostname (decided 2026-12-04; this replaces "without a deploy or a Cloudflare dashboard step", because a token that could do it for the engine could also change the live trip apps' Workers).
- Met in tests on 2026-12-04: `e2e/trip-create.spec.ts` and `e2e/theme-picker.spec.ts` take a new trip from the portal's form to its own themed address with an empty plan, on a local hostname with no deploy, and `worker/trip-create.test.ts` covers a real hostname waiting for its address and going live once confirmed. Done on the deployed engine on 2026-12-07 (4.5): the first real trip was created there, its hostname attached by hand, and sign-in from a real phone worked. The engine's own check of the address failed on that trip and "Mark as attached" was used; whether the check can ever pass on Cloudflare is still open (`open-questions.md` → To verify).

## Phase 5. Claude across a trip's life (3–4 weeks)

23 finished tasks are in [roadmap-done/phase-5.md](roadmap-done/phase-5.md).

Read `phase-5-scope.md` first: what runs today, how an agent reaches one trip, and what the earlier per-trip apps did with Claude, from how each trip was created to after it ended. 5.5 to 5.10 were added on 2026-12-04 from that review (`decisions.md`). Order of work: 5.0, then 5.1 to 5.4, then 5.5 to 5.10, then 5.11 to 5.15 (added on 2026-12-04 from the maintainer's notes, `decisions.md`).

- [ ] 5.4 The routine translates a newly published plan: it asks `GET /api/triage/plan/published` and runs `translate-published` when the current version is not complete in a trip's language. First real run: note its time and usage on a full plan. Engine side built: a person's publish marks the trip as having work, and `GET /api/agent/queue` counts `translations` (the trip's languages with no translated files for the current version yet; a run that publishes translates in the same run). Left: the routine running it (5.3) and the first real run's time and usage. First real run (2026-12-07, the first real trip): it could not translate, because a trip made with the setup form has no `i18n/glossary.<lang>.md` note and the translator stopped without one, so the trip stayed in the queue. Fixed the same day: a trip with no glossary is translated by the prompt's general rules (`scripts/translate-published.test.ts`). Still left: a real run that completes, with its time and usage.
- [ ] 5.10 Videos per trip. The routine's order: download with frames and transcript; ScrapeCreators (details and published captions, 1 credit, reused between steps); a direct download through ScrapeCreators; Supadata (AI transcript, short videos only); otherwise "needs local", shown in the app, for the owner to run `/process-videos` on a computer. Credits are shared by all trips: log each spend per trip. Engine side built: "Waiting to be watched" (`needs-local`) already shows in the app; each spend is recorded in its trip with `POST /api/triage/video-credits` (`video_credits`, totals at `GET`), with a `video.credits_spent` log line. Left: the transcript script calling it, and the cloud run of the fallbacks (5.3).
  - Result (2026-12-05, `docs/evidence/5.10/`): the transcript script records each spend (1 credit per ScrapeCreators call, 2 per started Supadata minute) through `POST /api/triage/video-credits` and never fails the transcript when recording fails; tests against a local fake server. Still open: the cloud run of the fallbacks (5.3).
- [ ] 5.14 English and Mexican Spanish for every trip by default; another language for one trip's plan from the setup form or the owner's settings, from the languages that have an interface catalogue; the picker is buttons up to three languages, a dropdown of native names above. Waits on the native speaker's reading of the Spanish (`open-questions.md`) for the default only. Done when: a new trip offers both, and a unit test covers the picker's switch to a dropdown.
  - Result (2026-12-05, `docs/evidence/5.14/`): one language registry (`src/shared/languages.ts`) with native names, checked against the interface catalogues; the picker is buttons up to three and a dropdown above (unit test at three and four); the setup form and a new owner-only "Languages for this trip" setting (`PUT /api/trip/languages`, refusing a language with no catalogue) choose a trip's languages. The default for a new trip is still English only, one line (`DEFAULT_TRIP_LANGUAGES`) and a pinned test, until the native speaker's reading (`open-questions.md`); five new Spanish strings are listed in the evidence for that reading.
- Done when: an idea submitted in each of two test trips is triaged in one run, each written only to its own trip; a test trip created with a profile and resources gets research pages and route sketches as an owner proposal, and the chosen route becomes a draft plan; a video idea is transcribed from the cloud through the fallbacks.

## Phase H. Harden before the move (2–3 weeks)

26 finished tasks are in [roadmap-done/phase-H.md](roadmap-done/phase-H.md).

Between phase 5 and phase 6, added on 2026-12-04 (`decisions.md`). Read `phase-h-hardening.md` first: how each audit finding is handled, the four batches, who owns which files, the models agents use and the review contract every batch pull request carries. Audit IDs (A1–A14 for the app, C1–C11 for the pipeline) are the audit's finding IDs; each task names the ones it closes. Every task starts by reproducing its findings on current `main` (H.0's table); a finding that does not reproduce is closed with that evidence instead of being fixed. Each fix lands with a regression test that fails on the old code, in the cheapest layer that can fail for the right reason.

Batch `phase-h-1`: the baseline, then isolation and test load (H.0 first; H.1 to H.5 in parallel, at most three agents at a time).

- Batch `phase-h-1` closes with the full local suite, the core journeys once at one worker on the integrated candidate with its manifest, a fresh Opus review, and the pipeline.

Batch `phase-h-2`: write semantics (H.6, H.7 and H.8 first; then H.10, H.11 and H.12; H.9 last).

- Batch `phase-h-2` closes as `phase-h-1` does.

Batch `phase-h-3`: pipeline coverage and upgrades (H.13, H.15 and H.16 in parallel; H.14 after H.13).

- Batch `phase-h-3` closes as `phase-h-1` does.

Batch `phase-h-4`: polish and the final gate.

- Done when: every accepted finding is closed with a regression test that failed before and passes now (or the reason it could not have one); two-trip tests cover every shared store (catalogue images, logs, agent runs); the `main` ruleset and production environment are read back as set; the core journeys pass at one worker on the final candidate with an evidence manifest matching its head commit; and H.19's review has no open finding.
- H.14b, taking the npm overrides out, is under "Waiting on other projects" (moved 2026-12-30): it waits on upstream releases and holds nothing up.
- Phase H done (2026-12-05): batches merged with merge commits as #24, #25, #26 and #27 and each deployed (the deploy eligibility step ran live on #26 and #27); `docs/evidence/phase-h-*/closing.md` hold each batch's closing runs and manifests; H.19's re-check closed the two findings it reopened (H.20, H.21). The repository's `sha_pinning_required` was turned on and read back the same day (H.14a).

## Phase U. Finding your way, help, feedback and admin (2–3 weeks)

All 8 tasks are finished. Their text, and the phase's working notes, are in [roadmap-done/phase-U.md](roadmap-done/phase-U.md).

- Done when: a person can get from any page back to where they came from and to the portal, read the help page from the portal and from a trip, and send feedback that arrives in the repository as a labelled issue; the sign-in email wears Travelisto's look; and a platform admin manages any trip's settings, people and life after the trip, and sees each trip's storage, requests and Robotita time.

## Phase D. Design review fixes (2–3 weeks)

All 16 tasks are finished, and so are D.16 and D.17, added on 2026-12-07 after the phase closed (Settings as a list of four places, from a critique of that page; then the navigation around it, from a review of the sidebar, tabs and hubs). Their text, and the phase's working notes, are in [roadmap-done/phase-D.md](roadmap-done/phase-D.md). D.18, D.18a and D.18b (text that grows with a person's text size, 2026-12-17) are there too, and D.19 and D.20 (Home's hero at 320 px with 200% text, 2026-12-29).

- [x] Done when: every task above is ticked; the critique scores no area under 28 out of 40 and the audit at least 17 out of 20; the maintainer has looked at the before and after screenshots of D.1 to D.9. Met on 2026-12-06: all sixteen tasks ticked; critique 28, 29, 28, 29 and 31 out of 40, audit 17 out of 20 (`docs/evidence/D.15/scores.md`); the maintainer reviewed the screenshots, asked for the tick boxes, dropdown arrows and Usage charts (`docs/evidence/D.review/`), and the phase was merged and deployed as pull request #43.

## Phase Q. Re-audit remediation before imports

All 25 tasks are finished. Their text, and the phase's working notes, are in [roadmap-done/phase-Q.md](roadmap-done/phase-Q.md).

- [x] Phase Q done when: Q.0–Q.17 are closed with their evidence and reviewed dispositions, Q.18–Q.23 (the deployed check) are closed with theirs, all three P1 scenarios are correctly handled, and the independent integrated review is complete. A deferred item has a reason, risk and explicit tracked owner/task; moving an unresolved finding into a hidden note does not close it. Phase 6 remains blocked until this gate is met.
  - Met on 2026-12-06. Deferred items, each with reason and risk: the residuals in `docs/evidence/Q.17/review.md` and `docs/evidence/Q.2/protocol.md` (What remains); the post-review fixes were not reviewed a second time; the decisions marked "the maintainer to confirm or reverse" in `decisions.md` (2026-12-06) are his.

## Phase F. Trip documents (about a week)

All 8 tasks are finished (2026-12-08, one pull request; from issue 70). Their text, and the phase's working notes, are in [roadmap-done/phase-F.md](roadmap-done/phase-F.md). The review's scores are in `evidence/F.8/` (critique 29, 30, 29 and 29 out of 40, audit 18 out of 20). Still open, both in `open-questions.md`: the phone check F.5 asked for first (a PDF opened from a home-screen install on an iPhone and on an Android phone) was not done, and the done-when below is on the deployed engine, so it waits for the deploy.

- Done when: on the deployed engine, an owner adds a two-language document from a phone and from the command line, a traveler finds it from Home in two taps, reads it in their language with the network off, and gets the new version after it is replaced; a follower never sees it.

## Phase 6. Move trips over (a few days each)

Starts only once phase H is done (decided 2026-12-04), and after phase U (decided 2026-12-05). Phase D (design review fixes, added 2026-12-05) also comes before it. **Phase Q's re-audit closure gate must also be met** (decided 2026-12-06); no trip import starts while that gate is open.

- Before 6.1: nine of an earlier per-trip app's migration files differ in text from the engine's (0001, 0002, 0004, 0008, 0013, 0015, 0019, 0037, 0046; found by H.15). Check that the importer's migration replay copes with that before importing.
- [ ] 6.1 Import the first earlier trip (a live one) after it ends and move its address to the engine. Its settings record needs what used to be in code: travelers, currency, time zone, weather towns, climate numbers, airport names and home time zones (see `fixtures/trips/lisbon-porto/trip.json` for the shape).
- [ ] 6.2 Import a second earlier trip (finished, so it can go first as the rehearsal): plan, bookings, spend, journal, photos and people.
- 6.3 Withdrawn on 2026-12-07 (`decisions.md`): the December 2026 trip is created on the engine (4.5), so there is nothing to import.
- [ ] 6.4 Once no live trip app remains on the zone, replace the exact hostnames with one wildcard route.
- [ ] 6.5 Retire the per-trip Workers and repos, once the maintainer has agreed an archive strategy (`open-questions.md`).
- Done when: for each imported trip, row counts per table match the source, every photo and file opens, and the maintainer has compared the main pages side by side with the old app.

## Phase T. Faster browser tests that stay true (1–2 weeks)

Added 2026-12-11 after the first measured full browser run: 22 minutes, two tests failing on `main` unseen, and 178 of 211 tests run by nothing automatic. The measurements, the reasons and how each fix is meant to work are in [testing.md](development/testing.md); read it before starting. Not tied to the phases above: start it when no other pull request's checks are running. One pull request per batch.

Batch `phase-t-a`, trim the suite. T.1 first, then T.2, T.3, T.4 in that order (they edit the same spec files); T.5 beside any of them.

5 finished tasks and the batch's done-when are in [roadmap-done/phase-T.md](roadmap-done/phase-T.md).

Batch `phase-t-b`, journeys against a built app.

5 finished tasks and the batch's done-when are in [roadmap-done/phase-T.md](roadmap-done/phase-T.md).

Batch `phase-t-c`, the checks run by themselves. It changes `.github/` and `ci/`: The maintainer reads it before it merges.

3 finished tasks (T.11 to T.13) are in [roadmap-done/phase-T.md](roadmap-done/phase-T.md).

Batch `phase-t-d`, the gate's own tests (added 2026-12-12; measurements and reasons in [roadmap-done/phase-T.md](roadmap-done/phase-T.md) and [testing.md](development/testing.md)). T.14 then T.15 (both edit `app/worker/test-harness.ts`); T.16 beside them.

3 finished tasks (T.14 to T.16) are in [roadmap-done/phase-T.md](roadmap-done/phase-T.md).

Batch `phase-t-e`, the gate's steps. It changes `.github/`: The maintainer reads it before it merges. After `phase-t-d` has merged.

3 finished tasks (T.17 to T.19) are in [roadmap-done/phase-T.md](roadmap-done/phase-T.md).

- [ ] Phase T done when: the nightly run has been green for a week, and a pull request that changes a page runs that page's journeys before it is pushed.

## Phase O. Open source, self-hosting and seeing the app (3–5 weeks)

Added 2026-12-15 (`decisions.md`, "The repository will be open-sourced"). Four aims: The maintainer sees a change before its pull request; anyone can see how the app works in each phase and role, and where the routine comes in; the app works fully without the routine; and the repository can be made public safely, so that someone else can host their own copy. Not tied to phase 6. Batch O-a comes first; O-b to O-f follow in order where they touch the same files, in parallel where they do not. O.23 is the maintainer's.

Batch `phase-o-a`, the local preview (replaces staging, issue #90).

5 finished tasks (O.1 to O.4, O.22) are in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).


Batch `phase-o-b`, the field guide.

1 finished task (O.5) is in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).


Batch `phase-o-c`, the app without the routine.

12 finished tasks (O.6–O.10g) are in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).

Batch `phase-o-d`, releases.

3 finished tasks (O.11–O.13) are in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).

Batch `phase-o-e`, privacy and history (the maintainer's steps marked).

7 finished tasks (O.14 to O.16, O.16c to O.16f) are in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).

Batch `setup-live-test`, a stranger's setup, live.

2 finished tasks (O.21, O.21a) are in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).

Batch `go-public`, the maintainer's step.

1 finished task (O.23) is in [roadmap-done/phase-O.md](roadmap-done/phase-O.md).

## Phase V. Tests checked from outside (2–3 weeks)

Added 2026-12-18 (`decisions.md`, "The tests get a second opinion from another model family"). Almost every test here was written by the same model family that wrote the code, so the two can share blind spots: a review of `main` that day found tests that pass without proving what their names claim (a refusal checked as "not 200", so a crash passes; core journeys that rewrite the server's answer they claim to test), whole areas no test reaches (a decimal comma typed into an amount, a trip west of UTC, the daylight-saving gaps `shared/deadline.ts` describes) and one real bug (`parseMoney` reads "12,50" as 1250). Three layers, cheapest first: checks with no model, which every copy of the repository gets with no key (V-a, V-b); a second opinion from a model of another family on any pull request that changes tests, which the maintainer approves and pays for once per pull request (V-c); and the maintainer, who merges. Not tied to the phases above; V-a can start at once. Batch V-c changes `.github/`: the maintainer reads it before it merges. It is left out of the first public release on purpose (decided 2026-12-29) and is built after it, in the public repository.

How the review is meant to work (the tasks below build it):

- **Only the maintainer starts a paid review, once per pull request, at the end.** (Changed 2026-12-30, V.15: on his own pull requests it starts by itself after green checks, up to a daily limit.) Pushes never call a model. When a pull request is ready, the maintainer puts the `test-review` label on it; the review runs once for that head commit and takes the label off. A later push that changes tests, or the code they test, makes the review stale: the check asks for the label again. At most two paid reviews per pull request (a repository variable); after that, only the maintainer's waiver label `test-review-waived` clears it.
- **It never runs the pull request's code.** The unprivileged pull request run already happens on every push. A second workflow (`workflow_run`, with the token) reads only text: the diff and the source files the changed tests import. Its script, prompt and model list come from the base branch, as `pr-scope.ts` and `pr-kind.ts` already do, so a pull request cannot soften its own reviewer. The model gets no tools and must answer in strict JSON; the diff is marked as data, and `@mentions` are stripped from what is posted. On every pull request run it sets the check **Test review** without calling a model: not needed (no test changed), waiting for the maintainer, stale, passed, findings, waived, or not configured.
- **Where it runs.** While the repository is private, on the local runner for its own branches; a fork's pull request on GitHub's runners, as everything else of a fork's is. Once public, GitHub's runners (free there): it is one request, not a test run.
- **The reviewer is from another family than the author.** The pull request template's "AI used" becomes a list of model families, and commit trailers (`Co-Authored-By:`) are read as a hint. The review uses the first family in the base branch's `test-review/models.json` that wrote none of it, and says which it chose and why. The maintainer's own work is written by Claude and reviewed by Codex (OpenAI) before the pull request, so its default is Google (Gemini). An author who declares nothing gets the default, and the comment says the author's model is unknown. A declaration can be wrong, so the model review is a second opinion, not the proof: what holds whatever model wrote the tests is V-a and V-b, and the maintainer.
- **A fork that hosts its own copy chooses for itself.** `TEST_REVIEW_PROVIDER` is `off` unless set (`copilot` with a Copilot token, or `gemini` with a Google AI Studio key); off, the check passes with "not configured". The checks in V-a and V-b need no key.

Batch `phase-v-a`, checks with no model. V.1 to V.4 edit `app/scripts/test-audit.ts` in that order; V.5 and V.6 beside them.

14 finished tasks (V.1 to V.7 and V.9 to V.15) are in [roadmap-done/phase-V.md](roadmap-done/phase-V.md).

Batch `phase-v-b`, mutation testing.

- [ ] V.8 A floor. After two weeks of V.7, a floor per area at the measured score less a margin, so a change that adds code its tests do not check fails the night. Done when: the floor is in the config with the dates of the scores it came from, and a night below it opens the issue.

Batch `phase-v-c`, the second opinion. Changes `.github/`: the maintainer reads it before it merges.

- [ ] Phase V done when: a planted pull request that weakens a test is stopped by the audit, the gate or the review; the nightly mutation score has been reported for two weeks; and a fork's pull request that changes tests spends nothing until the maintainer labels it.

## Phase A. Fixes from the 2026-12-21 audit (about a week)

Added 2026-12-21 (`decisions.md`, "The 2026-12-21 audit's urgent findings become phase A"). An independent read-only audit of commit `d69bd73` graded ten areas and ranked its findings Now, Next and Later; its report is kept outside this repository, so each task below says on its own what is wrong and what to do, with the audit's finding ids as labels only. This phase holds only the audit's "Now" items. Its "Next" and "Later" items and its Low findings are not here: the maintainer promotes them himself. Before fixing a finding, read the code and confirm it; a finding that does not hold is answered in the pull request, not "fixed".

One pull request per task (decided the same day), built in roadmap order, each branched from this phase's roadmap pull request so it can tick its own line. A.3, A.4 and A.8 change `.github/`: the maintainer reads them before they merge.

8 finished tasks (A.1 to A.8) are in [roadmap-done/phase-A.md](roadmap-done/phase-A.md).

- [x] Phase A done when: every task above is ticked and merged, the maintainer has set the health address (A.3), and a deploy after A.2 shows backups written each day on the admin trips page. Closed on 2026-12-30: the health address is set and the last deploy passed its check; the maintainer saw a backup dated that day on the admin trips page and closed the phase without waiting for a second day.

## Phase G. The assistant on ChatGPT or Gemini (1–2 weeks, a guess until G.1)

Added 2026-12-29 (`decisions.md`): a host chooses which AI runs the assistant. After O.23. What already fits any agent: the work queue, claiming a trip and every plan write are commands over the Trip API (`npm run agent`, `npm run plan`), and `AGENTS.md` is read by any tool. What is tied to Claude today: the wake-up call (`fireRoutine`, `app/worker/triage.ts`, sends Anthropic's headers), translation (`app/scripts/i18n/run.ts` starts `claude -p`), the skills' folder and `/skill` names, the saved prompt, and the app's words ("It is Claude, an AI made by Anthropic", `app/src/i18n/`).

9 finished tasks (G.1, G.2 and G.5 to G.11) are in [roadmap-done/phase-G.md](roadmap-done/phase-G.md).

- [ ] G.3 Translation through the chosen agent's command line (`ModelCall` in `app/scripts/i18n/run.ts` is the seam), with the same checks on every answer. Done when: the fixture plan is translated by each, and a bad answer from any is refused.
  - Built (not ticked): `assistantCaller` in `app/scripts/i18n/run.ts`, chosen by `--assistant` or `ASSISTANT`. On 2026-12-30 the fixture plan was translated by each of Claude and ChatGPT: 343 of 346 lines, the same three refused by both (G.6). `run.test.ts` shows a bad answer from either refused. Left: Gemini. Its command line (`agy -p`) is not tried, and documents no way to run without tools; plan text is not to be trusted, so it is refused until someone has tried it. Whether `codex exec` runs inside a Codex Cloud chat is part of G.4.
- [ ] G.4 The skills and the saved prompt run under each agent from one copy of the text. Done when: each one triages the same made-up idea and booking email on a test trip, keeps every shared rule in `trip-README.md`, and treats an instruction hidden in an idea as data. Shown here first for ChatGPT, since G.1's trial used no secrets: a scheduled run in the Codex Cloud chat gets its secrets, and still works days later.
  - Built (not ticked): one copy of the skills, linked from `.agents/skills/`, and one saved prompt. On 2026-12-30 ChatGPT and Claude each triaged the same made-up ideas and booking email from it and ignored an instruction hidden in an idea (`development/architecture.md` section 9, "What the trials showed"). Left: ChatGPT's scheduled run with its key in Codex Cloud, today and again days later (the maintainer allowed it, `decisions.md`); whether `codex exec` translates there; Gemini.

## Phase E. Changing a day on the day itself (2–3 weeks, a guess until E.2)

Added 2026-12-31 (`decisions.md`, "A day is changed on the day itself, at once, and past days stay open to travelers"). Today one day is changed in two places that do not know about each other: Edit day lays stop edits over the published plan at once (`app/src/shared/stop-edits.ts`), and Edit plan changes the draft, which reaches people at the next publish with everyone else's unpublished work. Edit plan does not show the stops added in Edit day. This phase makes the Day page the one place to change a day. Version history stays, kept without anyone doing anything; the draft and Publish stay for large changes and the assistant's work.

E.1 stands alone and helps first. E.4 and E.5 follow a mockup the maintainer has seen; ask him what he thought of it before building them.

- [x] E.1 Past days stay open. Any traveler changes a passed day's stops, during the trip and after it; an owner can lock past days at any time and unlock them, and can always change them. Touches `editableNow`, `editWindowEnd` and `moveTargets` (`app/src/shared/stop-edits.ts`), `outsideWindow` (`app/worker/stop-edits.ts`), the group rule `after_trip` and its words in Settings. Trips that stored "locked" or "admin" keep a sensible rule. The timer folds a passed day's edits into the plan (`app/worker/timer-stops.ts`), so an edit made after that fold must work and be folded too. Done when: Worker tests show a traveler adding a stop to yesterday and to a day of a finished trip, refused once an owner locks, and the owner still allowed; an edit after the fold shows and is folded once.
- [ ] E.2 One place a day's changes are kept. Design first, written in `development/architecture.md`: a day's change goes into the plan itself and is live at once, carries nobody else's unpublished work, is not blocked by an error elsewhere in the draft, works offline through the write queue, and leaves a draft of the same day in a state its author can understand. It says what happens to the `stop_edits` and `stop_orders` already stored, how two people changing one day at once is settled, and how many versions a busy day makes. Done when: the design is in the document with the options turned down and why, and the tasks below are corrected to match it.
- [ ] E.3 A stop keeps its identity. A stop with no linked place is known by its position in the day (`stopKeys`, `app/src/shared/stops.ts`), so by reading the code, reordering a day in Edit plan and publishing can move an earlier time change, note or Went mark to another stop. Not reproduced yet: reproduce it first. Done when: a test that failed before shows each edit and mark staying with its stop through a reorder and a publish.
- [ ] E.4 The Day page changes everything about the day in place: the title, the summary, and every stop whether planned or added (name, times, note, the way there, optional, who it is for, another day, off the day), with Undo. A new stop needs only a name. No separate form and no publish. Behind a switch. Done when: a browser journey changes a title and a planned stop and a second traveler sees both; looked at on a phone and a laptop, in English and Spanish.
- [ ] E.5 "Didn't go" asks "Did you go somewhere else instead?" (the maintainer's words, 2026-12-31: never assume they did; "No, we just skipped it" is an answer). The answer, typed or picked from places near by, takes the stop's time and is marked Went; the first stop stays, crossed out. It works with no assistant. Done when: a browser journey does it for yesterday on a trip with no assistant, and Undo puts both back.
- [ ] E.6 A day's history on the day: who changed what and when, and putting one change back. Done when: a Worker test puts back one change and leaves a later, unrelated one alone.
- [ ] E.7 Edit plan sends a day to the Day page instead of its own form, so there is one way to change a day; the old form and what E.2 replaces come out with the switch. The assistant's skills and the guide say the same (`trip-triage/references/days.md`, `trip-itinerary`), and the guide (`app/scripts/guide/`) gains a flow for changing a day. Done when: nothing in the app opens the old day form, and the guide has the flow.
- [x] E.8 The Edit plan forms save what a person means (form review, 2026-12-31). The steps box keeps spaces and Enter; a destination with no local name saves; the city chooser stores the word the rows use, not the destination's id; changing an alias, a retired wording or a "cannot change" ID never leaves a second row; a budget line has no Reject; a new task's "Everyone" is really chosen; "Use theirs" on a proposal takes their options too; Booked and Confirmed are not offered where publish refuses them; an impossible time, an end before its start and a link that is no link are refused at save, in plain words in both languages. Done when: a test for each fails before its fix and passes after.
- [ ] E.9 The forms ask for each fact once (form review, 2026-12-31). A day keeps its title, city and stops up front; summary, the day in words, overnight and status go under More, and weather and the photo nothing shows leave the form (stored values stay). Days, stops, proposals and pages honour More. A destination's order, dates and nights come from the days; fields nothing reads and bookkeeping (who added it, when, source ids) leave the forms. The assistant's skills write the same, smaller set (`trip-itinerary`, `trip-triage`), so it does not fill in what people no longer see. Each field is checked for a reader before it goes. Done when: a stop changed on a day leaves no second text that has to be changed with it, or the form says which one does.
- [ ] Phase E done when: a traveler on a trip with no assistant changes a day's title, swaps a stop for where they really went the day before, and a second traveler sees both, without anyone opening Edit plan.

## After the build: reviews

10 finished tasks (R.1 as H.16, R.4 as T.7) are in [roadmap-done/phase-R.md](roadmap-done/phase-R.md).

Not a phase. Pick these up once phase 6 is done, or sooner if the cost they describe starts to hurt.

- [ ] R.7 Trip shapes the plan data cannot yet express (found building the O.16f fixtures, 2026-12-17): a traveler's own car (every drive with no booking reads as "to book", so the fixtures group drives under a parent car row); a stay with hosts or at home (a hotel row that is not booked; "home" stored as a pickup point); hosts and visitors (roles are owner, traveler, follower only); a return flight linked to its outbound; a drive as its own timed stop in a day; parking as a kind of place; budget lines in more than one currency; a day trip as a destination with no night. Decide per item whether a real trip needs it before building any.
- [ ] R.8 A trip type, set when a trip is made, as part of a better Create a trip in the portal (asked for 2026-12-18). A trip says its shape with the same names as the fixtures (`many-cities`, `one-base`, `visitors`, `road-trip-short`, `road-trip-long`; `FIXTURE_SHAPES` in `app/scripts/fixture-trips.ts`), held in its profile and changeable later. The portal's Create a trip flow is redone around it so the assistant starts with better context: what the kickoff drafts (a road trip's drives and nightly stops, a visitors trip's base at the hosts' home with no hotel search), and how it helps plan and update the plan afterwards. Builds on the R.7 items a type needs. Done when: a trip made in the portal records its type, the assistant's kickoff reads it, and each fixture trip's `trip.json` carries its type so a fixture and a real trip of one shape are linked by one name.

## Waiting on other projects

Not a phase, and nothing here can be started: each waits for a release by someone else (`decisions.md`, 2026-12-30). Look when one of its packages is updated.

- [ ] H.14b Take the npm overrides out of `app/package.json` when upstream allows (`decisions.md`, 2026-12-29). `glob` goes when a `workbox-build` release uses glob 14.0.6 or newer (GoogleChrome/workbox#3610); `postcss-selector-parser` goes when a `@tailwindcss/typography` release takes 6.1.6 or newer (tailwindlabs/tailwindcss-typography#431); `minimatch` and `qs` under `@stryker-mutator/core` go when a Stryker release takes 11.0.8 and 6.16.1 or newer (added with V.7). Waits on the three projects. Done when: `overrides` is gone, `npm audit` shows nothing new, and the smoke tests pass.
  - Checked 2026-12-30: not yet. The newest releases, `workbox-build` 7.4.1, `@tailwindcss/typography` 0.5.20 and Stryker 10.3.0, still ask for the older versions.

## Not planned

See `architecture.md` → Left out. Do not start any of it without a new entry in `decisions.md`.
