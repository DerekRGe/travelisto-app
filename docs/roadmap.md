# Roadmap

_The work, in order. An agent takes the first unticked task of the current phase (`/next-task`), meets its done-when, shows the evidence, ticks it here and opens a pull request._

_Finished tasks are not in this file. Each phase's ticked tasks are in `roadmap-done/phase-<id>.md` with their full text (for example [roadmap-done/phase-3.md](roadmap-done/phase-3.md); the reviews R.1 to R.6 use `phase-R.md`). When a task number such as 3.16 or H.9 is not in this file, look it up there. A task is ticked here while its batch is open; the batch's pull request moves its ticked tasks to the done file in its last commit (decided 2026-12-07, `decisions.md`)._

_Some tasks, finished ones included, cite files under `docs/evidence/`, `docs/reports/` and `trials/`, and notes such as `open-questions.md` or `phase-5-scope.md`. They are no longer in this repository; they are in the maintainer's private repositories. So are the pull requests and issues cited by number up to the first public release (O.23). Nothing here depends on reading them. Finished tasks keep their text but for names: people and real trips were taken out on 2026-12-29 (O.16)._

**Phase Q (re-audit remediation before imports) is done (2026-12-06).** All 21 findings and the two coverage items from `reports/repository-audit-addendum-2026-12-06.md` are fixed and independently reviewed (`docs/evidence/Q.17/review.md`, pull request #46), and the deployed check's items are closed on the deployed engine: Q.18 (a page load makes fewer counted requests, #47; the zone's rule is unchanged), Q.19 (the test trip's plan imported and published), Q.23 (notifications on, one test notification received). Phase Q's gate on phase 6 is met. The same day Cloudflare Access came off the engine, so invited people can sign in (`decisions.md`). **Current work: phase A (fixes from the 2026-12-21 audit, added that day), first**, then what is left before phase 6, listed next, and **phase O (open source, self-hosting and the local preview, added 2026-12-15), starting with batch O-a**, and **phase V (tests checked from outside, added 2026-12-18), beside O**. Phase H's original audit work finished on 2026-12-05 (#24 to #27). H.14a's upstream dependency follow-ups remain visible in H. What is left of phase 5 stays there: first real routine runs (5.4, 5.7, 5.9, 5.10's cloud fallbacks) and items waiting on the maintainer. Phase U and phase D retain their existing scope and gates before phase 6; 6.1 still waits for the first trip it imports to end.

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

22 finished tasks are in [roadmap-done/phase-5.md](roadmap-done/phase-5.md).

Read `phase-5-scope.md` first: what runs today, how an agent reaches one trip, and what the earlier per-trip apps did with Claude, from how each trip was created to after it ended. 5.5 to 5.10 were added on 2026-12-04 from that review (`decisions.md`). Order of work: 5.0, then 5.1 to 5.4, then 5.5 to 5.10, then 5.11 to 5.15 (added on 2026-12-04 from the maintainer's notes, `decisions.md`).

- [ ] 5.4 The routine translates a newly published plan: it asks `GET /api/triage/plan/published` and runs `translate-published` when the current version is not complete in a trip's language. First real run: note its time and usage on a full plan. Engine side built: a person's publish marks the trip as having work, and `GET /api/agent/queue` counts `translations` (the trip's languages with no translated files for the current version yet; a run that publishes translates in the same run). Left: the routine running it (5.3) and the first real run's time and usage. First real run (2026-12-07, the first real trip): it could not translate, because a trip made with the setup form has no `i18n/glossary.<lang>.md` note and the translator stopped without one, so the trip stayed in the queue. Fixed the same day: a trip with no glossary is translated by the prompt's general rules (`scripts/translate-published.test.ts`). Still left: a real run that completes, with its time and usage.
- [ ] 5.10 Videos per trip. The routine's order: download with frames and transcript; ScrapeCreators (details and published captions, 1 credit, reused between steps); a direct download through ScrapeCreators; Supadata (AI transcript, short videos only); otherwise "needs local", shown in the app, for the owner to run `/process-videos` on a computer. Credits are shared by all trips: log each spend per trip. Engine side built: "Waiting to be watched" (`needs-local`) already shows in the app; each spend is recorded in its trip with `POST /api/triage/video-credits` (`video_credits`, totals at `GET`), with a `video.credits_spent` log line. Left: the transcript script calling it, and the cloud run of the fallbacks (5.3).
  - Result (2026-12-05, `docs/evidence/5.10/`): the transcript script records each spend (1 credit per ScrapeCreators call, 2 per started Supadata minute) through `POST /api/triage/video-credits` and never fails the transcript when recording fails; tests against a local fake server. Still open: the cloud run of the fallbacks (5.3).
- [ ] 5.14 English and Mexican Spanish for every trip by default; another language for one trip's plan from the setup form or the owner's settings, from the languages that have an interface catalogue; the picker is buttons up to three languages, a dropdown of native names above. Waits on the native speaker's reading of the Spanish (`open-questions.md`) for the default only. Done when: a new trip offers both, and a unit test covers the picker's switch to a dropdown.
  - Result (2026-12-05, `docs/evidence/5.14/`): one language registry (`src/shared/languages.ts`) with native names, checked against the interface catalogues; the picker is buttons up to three and a dropdown above (unit test at three and four); the setup form and a new owner-only "Languages for this trip" setting (`PUT /api/trip/languages`, refusing a language with no catalogue) choose a trip's languages. The default for a new trip is still English only, one line (`DEFAULT_TRIP_LANGUAGES`) and a pinned test, until the native speaker's reading (`open-questions.md`); five new Spanish strings are listed in the evidence for that reading.
- [x] 5.20 A question about an idea goes to whoever added it first (decided 2026-12-14, `decisions.md`). Today an idea acked `question` notifies every traveler and shows under Questions on Home for all of them. Change it so that: (a) the ack can say who the question is for, `sharer` (the default) or `group`; triage picks `group` only when the answer would change the day plans, and the engine picks it when the idea's author is no longer a traveler; (b) a `sharer` question notifies only the author and shows only on their Home, with two actions: answer it (a reply, as today), or "Ask everyone", which turns it into a `group` question, notifies the other travelers and shows it on everyone's Home; (c) a follow-up question on the same idea starts with the author again; (d) the triage skill's ideas reference and step 3 say when to choose `group`, and that a reply from the author alone is enough to act on a `sharer` question. No change for followers. Done when: Worker tests show a `sharer` question notifies only its author, "Ask everyone" notifies the rest once, and a `group` question notifies every traveler as before; a unit test shows Home's Questions hides another person's `sharer` question; checked by eye at phone and laptop width. Result: built (migration 0103 `question_for`; ack, "Ask everyone" PATCH, Home and idea sheet, triage skill and `pending`). Worker tests in `app/worker/notify-triggers.test.ts`, Home test `app/src/components/home/GroupQuestions.test.tsx`; screenshots at 390 and 1280 px in `docs/evidence/5.20/`.
- Done when: an idea submitted in each of two test trips is triaged in one run, each written only to its own trip; a test trip created with a profile and resources gets research pages and route sketches as an owner proposal, and the chosen route becomes a draft plan; a video idea is transcribed from the cloud through the fallbacks.

## Phase H. Harden before the move (2–3 weeks)

26 finished tasks are in [roadmap-done/phase-H.md](roadmap-done/phase-H.md).

Between phase 5 and phase 6, added on 2026-12-04 (`decisions.md`). Read `phase-h-hardening.md` first: how each audit finding is handled, the four batches, who owns which files, the models agents use and the review contract every batch pull request carries. Audit IDs (A1–A14 for the app, C1–C11 for the pipeline) are the audit's finding IDs; each task names the ones it closes. Every task starts by reproducing its findings on current `main` (H.0's table); a finding that does not reproduce is closed with that evidence instead of being fixed. Each fix lands with a regression test that fails on the old code, in the cheapest layer that can fail for the right reason.

Batch `phase-h-1`: the baseline, then isolation and test load (H.0 first; H.1 to H.5 in parallel, at most three agents at a time).

- Batch `phase-h-1` closes with the full local suite, the core journeys once at one worker on the integrated candidate with its manifest, a fresh Opus review, and the pipeline.

Batch `phase-h-2`: write semantics (H.6, H.7 and H.8 first; then H.10, H.11 and H.12; H.9 last).

- Batch `phase-h-2` closes as `phase-h-1` does.

Batch `phase-h-3`: pipeline coverage and upgrades (H.13, H.15 and H.16 in parallel; H.14 after H.13).

- [ ] H.14a Dependency follow-ups: `vite-plugin-pwa` 2.0 (a major; clears the glob and minimatch advisories), and the `ws` pins inside `@cloudflare/vite-plugin` when a release lifts them. Then turn on the repository's `sha_pinning_required` (every workflow is pinned since H.14).
  - Result (2026-12-05, `docs/evidence/H.14a/`): `vite-plugin-pwa` 1.3.0 → 2.0.0 taken (no config change; the built service worker is the same apart from hashes; every suite and the smoke passed), but it does not clear the advisories: 2.0 still uses the newest `workbox-build` (7.4.1), which pins the flagged `glob` and `minimatch`. `@cloudflare/vite-plugin` 1.72.0 is the newest stable and still pins `ws` 8.22.0 and a flagged miniflare. Both wait on upstream releases; no overrides. `sha_pinning_required` is on (read back `true`, 2026-12-05). Left open until those releases.
  - Update (2026-12-16): `@cloudflare/vite-plugin` 1.72.0 → 1.72.2 lifts the `ws` pin (8.23.1), so `npm audit` drops from 11 (4 high, 7 moderate) to 7 (0 high, 7 moderate). Version 2.x of the plugin (2.1.0) is a rewrite around `cloudflare.config.ts` (its `config` callback now returns a new config; `ai` and `vars` move), so it is not taken here. Left open: the 7 moderate advisories (`glob`, `minimatch`, `semver`, `postcss-selector-parser`) come from `workbox-build` 7.4.1 (still the newest) and `@tailwindcss/typography`; they wait on upstream releases. `sha_pinning_required` was already on (2026-12-05) but is not yet declared in `.github/settings/`; declare it when the actions settings file lands.
- Batch `phase-h-3` closes as `phase-h-1` does.

Batch `phase-h-4`: polish and the final gate.

- Done when: every accepted finding is closed with a regression test that failed before and passes now (or the reason it could not have one); two-trip tests cover every shared store (catalogue images, logs, agent runs); the `main` ruleset and production environment are read back as set; the core journeys pass at one worker on the final candidate with an evidence manifest matching its head commit; and H.19's review has no open finding.
- Phase H done (2026-12-05): batches merged with merge commits as #24, #25, #26 and #27 and each deployed (the deploy eligibility step ran live on #26 and #27); `docs/evidence/phase-h-*/closing.md` hold each batch's closing runs and manifests; H.19's re-check closed the two findings it reopened (H.20, H.21). The repository's `sha_pinning_required` was turned on and read back the same day (H.14a).

## Phase U. Finding your way, help, feedback and admin (2–3 weeks)

All 8 tasks are finished. Their text, and the phase's working notes, are in [roadmap-done/phase-U.md](roadmap-done/phase-U.md).

- Done when: a person can get from any page back to where they came from and to the portal, read the help page from the portal and from a trip, and send feedback that arrives in the repository as a labelled issue; the sign-in email wears Travelisto's look; and a platform admin manages any trip's settings, people and life after the trip, and sees each trip's storage, requests and Robotita time.

## Phase D. Design review fixes (2–3 weeks)

All 16 tasks are finished, and so are D.16 and D.17, added on 2026-12-07 after the phase closed (Settings as a list of four places, from a critique of that page; then the navigation around it, from a review of the sidebar, tabs and hubs). Their text, and the phase's working notes, are in [roadmap-done/phase-D.md](roadmap-done/phase-D.md). D.18, D.18a and D.18b (text that grows with a person's text size, 2026-12-17) are there too.

- [x] Done when: every task above is ticked; the critique scores no area under 28 out of 40 and the audit at least 17 out of 20; the maintainer has looked at the before and after screenshots of D.1 to D.9. Met on 2026-12-06: all sixteen tasks ticked; critique 28, 29, 28, 29 and 31 out of 40, audit 17 out of 20 (`docs/evidence/D.15/scores.md`); the maintainer reviewed the screenshots, asked for the tick boxes, dropdown arrows and Usage charts (`docs/evidence/D.review/`), and the phase was merged and deployed as pull request #43.

- [ ] D.19 The home hero at 320 px with 200% text (found in batch `phase-v-a`, 2026-12-20, from the #149 screenshots): the trip's dates ("9 al 14 de febrero de 2027") break one word to a line beside the countdown, and the route map behind the hero shows land far north of the route (the camera keeps room for the tall text above the route and centres off the trip). Done when: at 320 px and 200% text, in Spanish and English, the dates wrap as a phrase or move under the countdown, the map shows the trip's own route, and a browser check beside `tabbar.spec.ts`'s 320 px tests fails on today's layout and passes after.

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

- **Only the maintainer starts a paid review, once per pull request, at the end.** Pushes never call a model. When a pull request is ready, the maintainer puts the `test-review` label on it; the review runs once for that head commit and takes the label off. A later push that changes tests, or the code they test, makes the review stale: the check asks for the label again. At most two paid reviews per pull request (a repository variable); after that, only the maintainer's waiver label `test-review-waived` clears it.
- **It never runs the pull request's code.** The unprivileged pull request run already happens on every push. A second workflow (`workflow_run`, with the token) reads only text: the diff and the source files the changed tests import. Its script, prompt and model list come from the base branch, as `pr-scope.ts` and `pr-kind.ts` already do, so a pull request cannot soften its own reviewer. The model gets no tools and must answer in strict JSON; the diff is marked as data, and `@mentions` are stripped from what is posted. On every pull request run it sets the check **Test review** without calling a model: not needed (no test changed), waiting for the maintainer, stale, passed, findings, waived, or not configured.
- **Where it runs.** While the repository is private, on the local runner for its own branches; a fork's pull request on GitHub's runners, as everything else of a fork's is. Once public, GitHub's runners (free there): it is one request, not a test run.
- **The reviewer is from another family than the author.** The pull request template's "AI used" becomes a list of model families, and commit trailers (`Co-Authored-By:`) are read as a hint. The review uses the first family in the base branch's `test-review/models.json` that wrote none of it, and says which it chose and why. The maintainer's own work is written by Claude and reviewed by Codex (OpenAI) before the pull request, so its default is Google (Gemini). An author who declares nothing gets the default, and the comment says the author's model is unknown. A declaration can be wrong, so the model review is a second opinion, not the proof: what holds whatever model wrote the tests is V-a and V-b, and the maintainer.
- **A fork that hosts its own copy chooses for itself.** `TEST_REVIEW_PROVIDER` is `off` unless set (`copilot` with a Copilot token, or `gemini` with a Google AI Studio key); off, the check passes with "not configured". The checks in V-a and V-b need no key.

Batch `phase-v-a`, checks with no model. V.1 to V.4 edit `app/scripts/test-audit.ts` in that order; V.5 and V.6 beside them.

6 finished tasks (V.1 to V.6) are in [roadmap-done/phase-V.md](roadmap-done/phase-V.md).

Batch `phase-v-b`, mutation testing.

- [ ] V.7 Mutation testing on what changed, every night. Stryker (Vitest runner) mutates the source files `main` changed since the last night, in `src/lib`, `src/shared`, `src/components/budget` and `worker`, wherever the nightly run runs (the local runner here; GitHub's runners on a public copy). Surviving mutants are listed in the nightly issue by file and line; the score per area is kept from run to run. No threshold at first. Done when: one nightly reports a score, and a planted mutant in `parseMoney`'s comma handling is killed by V.5's tests.
- [ ] V.8 A floor. After two weeks of V.7, a floor per area at the measured score less a margin, so a change that adds code its tests do not check fails the night. Done when: the floor is in the config with the dates of the scores it came from, and a night below it opens the issue.

Batch `phase-v-c`, the second opinion. Changes `.github/`: the maintainer reads it before it merges.

- [ ] V.9 The review script, `app/scripts/test-review.ts`. It gathers the changed test files' diff and the source files they import, read from the pull request's head as text, never run, and caps the size (a larger diff answers "too large to review; review by hand"). It sends one prompt that asks which plausible bug in that code these tests would miss, and whether the diff weakened, deleted or mocked away an assertion, and it reads back strict JSON: findings, each with a file, a line, a severity (`blocker`, `should-fix`, `note`) and a reason. Two providers behind one interface: `copilot` (a fine-grained token with Copilot Requests) and `gemini` (a Google AI Studio key), both with tools off. The model list is `test-review/models.json`: families in order, each with a default model and a step-up (more reasoning effort, or a larger model) used when the diff touches `@core` journeys, sign-in or membership, money, or weakens a test (V.6's count). Done when: unit tests against a stand-in provider cover the context, the size cap, a malformed answer (fails closed, says so) and the `@mention` stripping; and a benchmark in `test-review/benchmark/` holds at least the 2026-12-18 patterns (a refusal checked as "not 200", a core journey's rewritten `/api/me`, an `expect` inside an `if`, a dropped assertion, the decimal comma) with the current default model's catch rate and cost recorded.
- [ ] V.10 The workflow. `test-review.yml`, on `workflow_run` of "Pull request checks", never checks out or runs the pull request's code, and takes its script, prompt and model list from the base branch. Every time, it sets the commit status **Test review** on the head commit without calling a model: not needed, waiting for the maintainer, stale, passed, findings, waived or not configured. It calls a model only when the `test-review` label was put on by someone in `TEST_REVIEW_APPROVERS` (a repository variable; the owner by default), the head commit has no review yet, and the pull request has had fewer than `TEST_REVIEW_MAX` paid reviews (2). It then takes the label off, posts one comment (a marker with the reviewed commit, the reviewer's family and model, and what it cost), and sets the status: `blocker` findings fail it until fixed and re-reviewed, or waived with `test-review-waived` by an approver. Runner: the same expressions as the rest (local for the repository's own branches while `CI_RUNNER_MODE` is `local`, GitHub's for a fork's), extended to `workflow_run` in `ci/runner-guard.sh` only if the local runner is used for it; `workflow-gate.test.ts` covers the new workflow. `.github/settings/main-ruleset.json` requires **Test review** on the maintainer's repository (`npm run github:apply`). Done when: on a test pull request, a push sets "waiting" and spends nothing; the label runs one review and posts it; a second push that changes a test sets "stale"; a third label after two reviews is refused with the waiver's name; a pull request from a test fork shows "waiting" and spends nothing until labelled.
- [ ] V.11 The reviewer is from another family. The pull request template's "AI used" lists model families as tick boxes (Anthropic, OpenAI, Google, xAI, other, none, unknown); the review reads them and the commits' `Co-Authored-By:` trailers, and picks the first family in `models.json` that wrote none of it. The comment says what was declared, what was found and which family reviewed. Nothing declared: the default family, and the comment says so. Done when: unit tests show the pick for Claude-only, Gemini-only, Claude and Gemini, and undeclared pull requests.
- [ ] V.12 Claude Code cannot start or waive a paid review. A PreToolUse hook refuses a `gh` command that adds `test-review` or `test-review-waived` to a pull request, or approves a pending deployment, with a message that says the maintainer does it; `claude-config.test.ts` covers it. The maintainer's session flow changes with it: a pull request that changes tests waits for his label before it is merged, even when its other checks pass. (A session uses the maintainer's own `gh` login, so GitHub cannot tell the two apart; the hook is the guard.) Done when: the hook refuses each command in a test, and `/pre-pr-review` says to ask the maintainer for the label on a pull request that changes tests.
- [ ] V.13 New models are found, and switched to only by a pull request. A monthly job (`schedule`; off in a fork unless `TEST_REVIEW_PROVIDER` is set) reads the provider's model list, compares it with the last one it saw, and opens or adds to the issue "New models for the test review" with each new model of a family in `models.json`. A candidate runs V.9's benchmark (`npm run test-review -- --benchmark --model <id>`) and is taken only if it catches at least as many and the cost is acceptable, in a pull request that records the decision. Done when: the job, run by hand against a saved list with one model added, opens the issue naming it, and the benchmark command prints catch rate and cost for two models.
- [ ] V.14 The docs. `docs/development/testing.md` gets "The second opinion" (when it runs, what the statuses mean, the waiver, the benchmark) and the new audit rules in its rules table; `CONTRIBUTING.md` says what a contributor sees on a pull request that changes tests and why the "AI used" ticks matter; `docs/hosting/runners.md` and `docs/hosting/self-hosting.md` say how a copy turns the review on (provider, secret, runner, cost); `docs/hosting/configuration.md` lists `TEST_REVIEW_PROVIDER`, `TEST_REVIEW_APPROVERS`, `TEST_REVIEW_MAX` and the secrets. Done when: `npm run docs-drift` passes and each page's commands work as written.

- [ ] Phase V done when: a planted pull request that weakens a test is stopped by the audit, the gate or the review; the nightly mutation score has been reported for two weeks; and a fork's pull request that changes tests spends nothing until the maintainer labels it.

## Phase A. Fixes from the 2026-12-21 audit (about a week)

Added 2026-12-21 (`decisions.md`, "The 2026-12-21 audit's urgent findings become phase A"). An independent read-only audit of commit `d69bd73` graded ten areas and ranked its findings Now, Next and Later; its report is kept outside this repository, so each task below says on its own what is wrong and what to do, with the audit's finding ids as labels only. This phase holds only the audit's "Now" items. Its "Next" and "Later" items and its Low findings are not here: the maintainer promotes them himself. Before fixing a finding, read the code and confirm it; a finding that does not hold is answered in the pull request, not "fixed".

One pull request per task (decided the same day), built in roadmap order, each branched from this phase's roadmap pull request so it can tick its own line. A.3, A.4 and A.8 change `.github/`: the maintainer reads them before they merge.

- [x] A.1 The sign-in redirect stays on this origin (SEC-01). `safeNext()` in the sign-in page's script (`app/worker/sign-in-pages.ts`) followed `?next=` when it began with one `/` and held no backslash; `/?next=/%09/evil.example` passed, the browser drops the tab, and a just-signed-in person landed on another site. Now `next` must start with exactly one `/`, is resolved with `new URL(next, location.origin)`, and is followed only when the origin is unchanged; anything else goes home. Done when: a test that runs the page's shipped script through an accepted code fails on tab, newline, CR, backslash, `//` and percent-encoded forms before the fix and passes after. Built in pull request #155, opened before this phase (it did not wait for the roadmap).
- [x] A.2 The cron's D1 budget fits this deployment, and a deferral is seen (PERF-03, OBS-06). The 5-minute tick meters its shared-D1 queries against `D1_QUERY_LIMIT` (`app/worker/d1-budget.ts`); unset, it assumes 50, the Workers Free limit. This deployment is on Workers Paid (1000) but never sets it (`app/wrangler.jsonc` `vars` has no `D1_QUERY_LIMIT`, and `wrangler deploy` drops a dashboard-only variable), so once about 42 queries are counted, `backupTick` (`app/worker/backup.ts`, `if (!d1Room(env, 8)) return 0`) and the notification sends leave their work for the next tick every tick. The backup skip writes no log line at all; notifications already log `notify.deferred` per trip, but nothing adds the tick up. Fix: set `"D1_QUERY_LIMIT": "1000"` in `app/wrangler.jsonc` `vars` (the maintainer's own deployment; the default in `d1-budget.ts` stays 50 for self-hosters who may be on Workers Free, and `docs/hosting/configuration.md` says so); log a registered warn event (in `app/src/shared/log-events.ts`) when a backup is put off for room, and one warn line at the end of a tick that deferred anything, with how much and the limit in force; and on the admin trips page (`app/src/portal/AdminTripsPage.tsx`, which already shows the last backup's date) mark a trip whose last backup is more than two days old, or that has none and is more than a day old, as overdue in words, not only a colour. Done when: Worker tests show a backup put off for room logs its event, a tick that deferred work logs the summary line and an undeferred tick does not; a unit test shows the overdue mark; `npm run docs-drift` passes.
- [x] A.3 A deploy is checked after it goes live, against a health route that touches the stores (CI-02, OBS-12). `GET /api/health` (`app/worker/api-apps.ts`, also on the portal app) answers `{ ok: true }` without reading anything, so it is green during a D1 outage; and `.github/workflows/deploy.yml` ends at `npx wrangler deploy`, so a deploy that succeeds and then fails is found by a person. Fix: the health route reads the shared D1 (one cheap query) and answers 503 with `{ ok: false }` when it fails, with no detail that names a store's error; after the deploy step, a step requests the health address (a repository variable, for example `HEALTH_URL`) with a few retries and fails the run when it never answers 200. With the variable unset, the step says so in the run and passes, so a fork's pipeline is unchanged. `app/scripts/smoke/workflow-gate.test.ts` covers the new step; `docs/hosting/deploy-pipeline.md` says what the step checks and how to set the variable. Done when: Worker tests show 200 with a working D1 and 503 with a failing one; `workflow-gate.test.ts` passes with the step; the maintainer sets the variable.
  - Built (not ticked): the health route reads D1 and answers 503 when it cannot (`app/worker/health.test.ts`), and the deploy's last step checks `HEALTH_URL` with retries (`workflow-gate.test.ts`). The maintainer set the repository variable `HEALTH_URL` on 2026-12-29.
- [x] A.4 Dependencies are watched (CI-01). Nothing in `.github/` watches dependencies: no Dependabot, no dependency review, and `npm run audit` is the repository's test-quality audit, not `npm audit`. Fix: `.github/dependabot.yml` for npm in `app/` only, with `open-pull-requests-limit: 0` so it opens pull requests only for security advisories (not routine updates, which would each run the pipeline; workflow actions stay refreshed by hand, decided 2026-12-21), with the `fix` label so the `PR gate` accepts them; an `npm audit --omit=dev --audit-level=high` step on pull requests; and GitHub's dependency review action, which needs a public repository (or a paid security plan), skipped while the repository is private. Secret scanning and push protection are already listed under O.23 for when the repository goes public. `workflow-gate.test.ts` covers the new steps; `docs/hosting/deploy-pipeline.md` lists them. Done when: `workflow-gate.test.ts` passes, `npm audit --omit=dev --audit-level=high` exits 0 on `main`, and the Dependabot file validates.
  - Built (not ticked): the file, the two gate steps, their tests and the docs. The maintainer turned on Dependabot alerts and security updates on 2026-12-29; GitHub parses `dependabot.yml` once merged (Insights → Dependency graph → Dependabot).
- [x] A.5 Plan markdown is sanitized (SEC-05). `renderMarkdown` (`app/src/shared/plan/markdown.ts`) runs remark-parse, remark-gfm, remark-rehype and rehype-stringify with no sanitizer, so `[x](javascript:alert(1))` in a plan page renders `<a href="javascript:alert(1)">`, which `DocContent.tsx` puts into the page with `dangerouslySetInnerHTML`; only the content security policy stops it running. `rehype-sanitize` is in `app/package.json` and imported nowhere. Fix: add it to the pipeline, right after remark-rehype, with a schema that keeps what the pipeline needs (task checkboxes, heading ids without a prefix, the attributes the repo plugin adds after it) and refuses any link scheme but `http`, `https`, `mailto` and relative addresses. Say in the pull request where `renderMarkdown` runs and whether pages rendered before the change are re-rendered or keep their stored HTML. Done when: a unit test shows `javascript:` and `data:` links lose their `href` and a raw `<script>` stays out, and the existing markdown tests (task ids, heading links, `.md` links, external links) pass unchanged. Plans published before this change keep their stored HTML until their next publish (a publish with no pending edits is refused), so the content security policy remains the guard for those; a re-render of the current version is a follow-up.
- [x] A.6 The every-trip token is not readable by a coding agent without asking (SEC-04). `TRIAGE_TOKEN` passes `triageAuth` (`app/worker/auth.ts`) for every trip, and on a computer it is kept in `app/.triage.env`. `.claude/settings.json` allows `Read` and `WebFetch` with no prompt and its deny list does not cover `.triage.env`, while the trip skills read booking emails, video transcripts and ideas people typed: a prompt injection in one trip's content could read the token and send it out. Fix: deny `Read(**/.triage.env)`; drop the blanket `WebFetch` allow (a fetch asks first in a local session); check that no skill or script needs either (scripts read the file themselves, not through Claude's `Read`). `app/scripts/claude-config.test.ts` covers the deny rule. Per-trip tokens for the local path are a larger change and not part of this task. Done when: `claude-config.test.ts` fails without the deny rule and passes with it, and `.claude/skills/trip-README.md` says a fetch may ask first.
- [x] A.7 The README's first command works, and `index.ts` states the middleware order that exists (DOC-2, DOC-5). `README.md`'s quick start runs `git checkout v1.0.0`, but there are no tags yet (`app/package.json` is 0.9.0, and O.23 tags `v1.0.0`), so step one fails; `docs/hosting/self-hosting.md` has the same instruction. `app/worker/index.ts`'s header says the middleware order is the preview guard, the triage token, the traveler gate "(Access)", then the change rate limit; the order in `app/worker/api-apps.ts` is the route matcher, the dev clock, the preview guard, the archive guard, the open sign-in, portal and feedback routes, the triage token, the platform-admin gate, then membership (`userAuth`), the change rate limit and idempotency, and Cloudflare Access is no longer in front. Fix: the README and the guide say to use `main` until `v1.0.0` is tagged (O.23 changes them back); the header points to `api-apps.ts` as the one place the order is written, and that file's comments state it. Done when: `npm run docs-drift` passes and the README's commands run in a fresh clone.
- [x] A.8 A deploy waits for the maintainer (SEC-03). `.github/settings/production-environment.json` has `"reviewers": []` and `main-ruleset.json` requires no approval, so anything with write access, a coding agent's session included, can merge and ship to production; `CODEOWNERS` is advisory. Required approvals on pull requests do not fit one maintainer (GitHub does not let an author approve their own), so the guard is a required reviewer on the `production` environment: the deploy job waits until the maintainer approves it in Actions. GitHub offers required reviewers on a private repository only on its Enterprise plan, so it is applied when the repository goes public (O.23). Fix: the maintainer as the `production` environment's reviewer in the settings file, in a form a fork can change to its own owner; `npm run github:apply` and `github:check` (`app/scripts/github-settings.ts`) apply and check it; `docs/hosting/deploy-pipeline.md`, `CONTRIBUTING.md` and the `next-task` skill (merge, then the maintainer approves the deploy) say so; O.23 lists it. Record the decision. Done when: `github-settings.test.ts` shows apply sends the reviewer and check reports a missing one, and the docs agree.

- [ ] Phase A done when: every task above is ticked and merged, the maintainer has set the health address (A.3), and a deploy after A.2 shows backups written each day on the admin trips page.

## Phase G. The assistant on ChatGPT or Gemini (1–2 weeks, a guess until G.1)

Added 2026-12-29 (`decisions.md`): a host chooses which AI runs the assistant. After O.23. What already fits any agent: the work queue, claiming a trip and every plan write are commands over the Trip API (`npm run agent`, `npm run plan`), and `AGENTS.md` is read by any tool. What is tied to Claude today: the wake-up call (`fireRoutine`, `app/worker/triage.ts`, sends Anthropic's headers), translation (`app/scripts/i18n/run.ts` starts `claude -p`), the skills' folder and `/skill` names, the saved prompt, and the app's words ("It is Claude, an AI made by Anthropic", `app/src/i18n/`).

- [ ] G.1 Find out what each service can do on a person's own subscription, from its current documentation and one trial run each: run on a schedule with nobody's computer on, be started by a web request, hold secrets, reach the trip's address, and read a repository's skills. For any "no", say what replaces it (a schedule instead of a wake-up; the host's own computer or a GitHub Actions job; an API key and what it costs). Done when: a table for Claude, ChatGPT (Codex) and Gemini is in `docs/development/architecture.md`, and the maintainer has chosen the way for each.
- [ ] G.2 One setting for the wake-up: the Worker sends the request its service expects, or none. Claude stays the default and existing copies need no change. Done when: Worker tests cover each choice and an unset one.
- [ ] G.3 Translation through the chosen agent's command line (`ModelCall` in `app/scripts/i18n/run.ts` is the seam), with the same checks on every answer. Done when: the fixture plan is translated by each, and a bad answer from any is refused.
- [ ] G.4 The skills and the saved prompt run under each agent from one copy of the text. Done when: each one triages the same made-up idea and booking email on a test trip, keeps every shared rule in `trip-README.md`, and treats an instruction hidden in an idea as data.
- [ ] G.5 The app, `npm run setup`, the hosting guide and the README name the assistant the host chose. Done when: no screen says Claude on a copy that runs another, in both languages.

## After the build: reviews

5 finished tasks are in [roadmap-done/phase-R.md](roadmap-done/phase-R.md).

Not a phase. Pick these up once phase 6 is done, or sooner if the cost they describe starts to hurt.

- [ ] R.1 Moved to phase H as H.16 on 2026-12-04 (test load started to hurt). Kept here for its reasoning. Measured on 2026-12-12: imports are 2 to 3% of a Worker test file's time, so this shortens what `vitest related` selects, not the gate (the gate's time is T.14 and T.15). How Worker tests load the app. Every Worker test file builds its app through `createHarness` (`app/worker/test-harness.ts`), which imports the whole Worker. So each file starts every route group, and a change to any Worker file reaches nearly every Worker test (`worker/accounts.ts` reaches 58 of 61 files). This is a test-design choice, not a flaw in the Worker: the routes are already separate `register…Routes(app)` modules. Option: let a test mount only its own route groups behind the same session and membership middleware, and keep the full app for the tests that prove every route checks membership and that trips stay isolated. Done when: the Worker suite's time, and how many files `vitest related` selects for one Worker file, are measured before and after, and the change is kept only if both drop.
- [ ] R.4 Moved to phase T as T.7 on 2026-12-11 (`docs/development/testing.md`).
- [ ] R.7 Trip shapes the plan data cannot yet express (found building the O.16f fixtures, 2026-12-17): a traveler's own car (every drive with no booking reads as "to book", so the fixtures group drives under a parent car row); a stay with hosts or at home (a hotel row that is not booked; "home" stored as a pickup point); hosts and visitors (roles are owner, traveler, follower only); a return flight linked to its outbound; a drive as its own timed stop in a day; parking as a kind of place; budget lines in more than one currency; a day trip as a destination with no night. Decide per item whether a real trip needs it before building any.
- [ ] R.8 A trip type, set when a trip is made, as part of a better Create a trip in the portal (asked for 2026-12-18). A trip says its shape with the same names as the fixtures (`many-cities`, `one-base`, `visitors`, `road-trip-short`, `road-trip-long`; `FIXTURE_SHAPES` in `app/scripts/fixture-trips.ts`), held in its profile and changeable later. The portal's Create a trip flow is redone around it so the assistant starts with better context: what the kickoff drafts (a road trip's drives and nightly stops, a visitors trip's base at the hosts' home with no hotel search), and how it helps plan and update the plan afterwards. Builds on the R.7 items a type needs. Done when: a trip made in the portal records its type, the assistant's kickoff reads it, and each fixture trip's `trip.json` carries its type so a fixture and a real trip of one shape are linked by one name.

## Not planned

See `architecture.md` → Left out. Do not start any of it without a new entry in `decisions.md`.
