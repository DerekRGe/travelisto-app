# How the trip skills grow

For whoever changes a trip skill (`.claude/skills/trip-*`). There is one copy: `.agents/skills/` holds a link to each folder, so Codex finds the same files. A new skill needs its link too (`ln -s ../../.claude/skills/trip-<name> .agents/skills/trip-<name>`); `npm test` fails without it. Write for any assistant: name no feature of one tool. What the skills are and how a run starts: `.claude/skills/trip-README.md`. Decided on 2026-12-09 (issue 83, `docs/decisions.md`).

## The rule

**Never shorten a sentence to make room.** When a file is full, split it. A skill's size is measured by what a run reads, not by what is in its folder.

| Part | Limit | Who reads it |
|---|---|---|
| `SKILL.md` | 10,000 bytes | Every run of the skill, first |
| Each `references/<name>.md` | 10,000 bytes | Only a run with that kind of work, when `SKILL.md` sends it there |
| The folder | None. `npm run trip-neutral` prints each skill's sizes | |

`npm run trip-neutral` and `npm test` (`app/scripts/trip-skills.ts`) check the limits and the structure below, and each failure says how to fix it.

## Adding to a skill

1. **A new rule for work a reference file already covers** goes in that file.
2. **A new kind of work** gets its own file, `references/<kind>.md`, and a line in `SKILL.md` beside the step that needs it, saying when to read it. In `trip-triage` that is also a row in the "Read it when" table. One file per kind of work a run can have or not have: a run with no bookings should never read the booking rules.
3. **A full reference file** is split by the same test: which part does a run need without the other?
4. **`SKILL.md` holds what every run needs**: the rules for every run, how it starts and releases, the order of the work, when to read each reference, the publish decision and the summary. Keep the rules for every run near the top: when a long run's context is compacted, the start of a skill is what survives.
5. **A reference file is reached from `SKILL.md` only.** It may point to a section of a sibling (`references/proposals.md`, "Big or small"), but a run must never need one reference to find another. Another skill points in as `trip-<skill>` → `references/<name>.md`, "<section>". The check follows every pointer to its file and its heading.
6. **A step other skills name keeps its number** (`/trip-triage` step 6). Leave a short step in `SKILL.md` that sends the run to the reference.
7. **Its own skill** only when the work has its own caller and its own scope, as `/trip-log-booking` and `/trip-process-videos` do. A step inside a run is a reference file, not a slash command.

## Rules that must not be lost

A rewrite can drop a rule without anyone deciding it. Each rule a run must keep is listed in `app/scripts/trip-skill-rules.ts` with the file that holds it, the words that carry it and why it exists; `npm test` fails when one is gone.

- Add an entry when a rule exists because something went wrong, or protects money, privacy, another person's work or the owner's decisions.
- To reword a rule, change the sentence and its entry in the same commit. To drop one, delete the entry: the diff then shows the decision.
- The list proves the words are there, not that a run follows them. A rule the server can enforce is better there, with a Worker test: move it, print what the run should do next in the command's output, and delete the sentence and its entry. The guarded publish (`plan publish --triage-since`) and the ticket count on a booking ack are done this way.
- A deployment setting a run must follow is read from the Trip API, never assumed. The photo rule (`PHOTO_RULE`, roadmap O.9) is printed by `images missing` and enforced by `images add` and the server: under `open` (the default) a run stores only openly licensed photos (`images auto`, then `images find`) and never a merely credited one; under `credited` it may also take the best photo it finds, with its credit and source (`trip-itinerary/SKILL.md`, "Photos").
- `trip-triage/SKILL.md` must name every kind of waiting work the Worker returns (`app/src/shared/triage-pending.ts`): adding a kind to the Worker fails the typecheck until it is in that list, and the test until the skill routes it.

## The routine's prompt

`docs/development/routine-prompt.md` is the repository's copy of the prompt saved in the cloud routine. It starts skills by name and names no file inside one, so the changes above never need it edited.

## Work the queue starts that is not in `pending`

`trip-triage` also does work no person submitted: the look through a trip's own sites to search (step 6a, `references/discover.md`, decided 2026-12-10). It is not a key of `pending`: the queue counts it (`discover`) and `triage-client.ts discover` says whether it is due, so a run with none of it reads one line and never opens the reference file. Its limits (how often, how many pages, how many options, no duplicate, no event outside the trip) are the Worker's, checked by `discover-check` and `discover-done`; the sentences a run must still keep (read as a visitor, never sign in, never copy a review's text, only the listed sites) are in the kept-rules list.

## Not done yet

- **Runs on fixtures.** A text check cannot show how a run acts. Trying one by hand works: put `AGENT_TOKEN=<any made-up value>` in `app/.dev.vars`, start `npm run preview:local`, and give the assistant that value and `PORTAL_URL=http://portal.localhost:<port>`; on a system that does not resolve `*.localhost`, add the names to its hosts file (first done on 2026-12-30, roadmap G.4: an idea, a booking email and an idea with a hidden instruction). The next step is a small set of runs against the made-up trip (bookings only, a quick add only, another editor's unpublished work, an error in a row the run did not write, tickets that do not match, mixed work), checking which reference files were read, what was published or held, and that the run acked and released. They run on a computer, on the operator's Claude subscription, never in GitHub Actions.
- **Measured context.** Sizes here are bytes on disk. What a run actually loads has not been measured; revisit the 10,000-byte limits when it has.
