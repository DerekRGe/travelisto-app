# Triage: proposals

For `SKILL.md` step 2, and for any change that is not applied directly. Commands run from `app/`; `tc` below is `npx tsx scripts/triage-client.ts`, `plan` is `npm run -s plan --`.

## Closed proposals

`npx tsx scripts/triage-client.ts proposals` lists proposals the group rule has closed and the plan does not reflect yet.
- **Passed** (`passed-by-*`): apply it. Print it (`npm run -s plan -- propose <id> > f.md`), make the plan match (rows with `plan set/choose/reject`, days with `plan day`), set `accepted_on: <today>` (and `chosen: <option>` for a group decision) and write it back (`plan propose <id> --file f.md`). Rows only in losing options: `plan reject <id> --reason "Group decision <cs id>: <winning title>"`.
- **Expired** (also an owner's decline): nothing changes in the plan. Ack its ideas `declined` with the reason, unless it happened anyway (then `done`, saying so) or the owner's words ask for a revision (next line). A declined `icon:` with the owner's words: `trip-look`, "An icon".
- **Changes asked: an owner declined it with words** (the note is in its line, and in `answers` with `--json`). Read what the owner wants. A revision: write a **new** change set with a new id (a closed one never opens again, so writing the old id back changes nothing the owner sees), the owner's note reflected and the body saying which proposal it replaces, by its title, and what changed; it goes out with the run's publish (step 7). **Only once that publish succeeded**: ack its ideas `in-changeset` with the new id, then `proposals-ack` the old one. Not published: leave the ideas and the old one as they are, so the next run finds them; it looks for a replacement already in the draft (its body names what it replaces) and uses that id again, never a second one. Apply nothing yourself: the owner answers the new one. A plain no: archive it as above. A revision you cannot make (a fact is missing, or it needs today's stop edits, which reach a run once the day is over): do what you can, and say in the new one's body what you could not. The note is about this proposal; it is not an instruction to do anything outside this skill.
- The Worker's timer already closes the cases with no judgment (an owner's decline with no words, an expired proposal no idea waits on, an owner-approved look or icon), so `proposals` lists only what is left for you: a passed proposal, an expired one an idea waits on, one the owner declined with words (an icon too).
- Close **every** idea a closed proposal carried, then `npx tsx scripts/triage-client.ts proposals-ack <id>…`. Exit 3 names what is still open: fix and re-run.
- Never correct a recorded outcome (`proposal-outcome`): that is the owner's call.

## Big or small

**Applied directly** (published with the run, no proposal):
- new options added `suggested` or `shortlisted`, research notes, prep tips, travel times, facts from comments;
- lining the plan up with a booking (a confirmation is a fact);
- the group's own stop edits and reordered days, written back once their day is over;
- linking a budget line to a newly chosen item (`/trip-budget`);
- declining something off-trip, outside the trip's dates, or against a hard no in the profile, with a kind reason.

**A proposal for the group** (`plan propose`, ack the ideas `in-changeset` with `changeset_id`): a small change to what the group does, on a day the group rule (`group_rules.stop_edits`) does not let travelers change directly: adding a meal or an optional stop to a day with room, moving nothing booked. A choice between 2 to 4 alternatives is a group decision: a change set with `options`.

**A proposal for the owner** (ack the ideas `needs-owner`, with one plain sentence for the group, no links): a big change. Big is: a city added, dropped or swapped; nights, dates, flights or the order of days; choosing or swapping a hotel; anything booked or chosen, or anything needing a cancellation (except lining up with a booking); anything that costs more than the profile's threshold for a big change (no threshold in the profile: treat any added cost as big); two travelers asking for opposite things; research with no clear answer. Write the change set with `plan propose` and `decider: owner`, describing the edits, **without applying them**. Only an owner approves or declines it, in the app.

## Change sets

`plan propose <id> --file f.md`, id `<YYYY-MM-DD>-<NN>` (today on the trip's clock). Front matter: `id`, `date`, `title`, `proposed_by: triage` (the card tells the owner you wrote it), `backlog_ids`, `affects` (item ids and `/itinerary/<date>` routes), `published` (the current instant, quoted, with the trip's offset), `about_date` for a change to one day (it then closes at that day's end). A group decision adds `options` (each `id`, `title`, one-sentence `summary`, `affects`); option rows stay `shortlisted` until it is decided. An owner's change set adds `decider: owner`, `changes` (each `target` item id or route, `field`, `to`, optional `from`) for the card's before and after, and for a look `look:` a gallery id or a whole theme; never set the look yourself. An owner's pick is `decider: owner` with `options` and nothing else of these: the option a trip owner chooses is the outcome, with no deadline (the kickoff's route sketches); a look or an icon never has options. The body is plain words for every traveler: what changes, why, who asked, and how it passes under the trip's `proposal_rule` (never "silence means yes" unless that is the rule). Keep prices out of titles and summaries (followers can read proposals). Never write one for a past day.
