# Triage: Explore options added by hand

For `SKILL.md` step 7, when `quickAdds` (step 0.2) lists anything. Commands run from `app/`; `plan` below is `npm run -s plan --`.

## What they are

A traveler or the owner added the option in Explore with a name, a city and perhaps a map link. It is a `suggested` row of the draft, and **the whole group already sees it in Explore**, marked "New · details coming"; people may already have reacted to it. The person put it there as an option for the group to use. This run tidies it up afterwards. It does not decide whether the option belongs.

## Rules

- **A run never rejects, hides, renames or replaces an option a person added by hand**, and never fails over one. Not for a duplicate, a place off the route, a profile rule, or a place it cannot find. Only a person turns it down. A likely duplicate of another row, or a clash with the profile, goes in the row's `notes` and in the run summary.
- **Keep what the person wrote.** `name_en`, `city`, `status`, `suggested_by`, `added_on`, `source_type`, `source_url` (the map link) and any `lat`/`lng` already on the row stay as they are. Fill empty fields only. The form's own defaults are not the person's words and may be corrected when a source says otherwise: a restaurant's `tier` (`local`), an experience's `kind` (`activity`), a shop's `kind` (`store`).
- If a fact the person gave looks wrong, say so in `notes`. Do not overwrite it.

## Fill in each id in `quickAdds`

1. `plan get <id>`. Note its `# revision <n>` line: it names the row as you read it. Research the place: its map link first, then the official site and reviews.
2. One `plan set <id> --revision <n> field=value …` with what is empty and you have a source for:
   - every kind: `name_local`, `address_local`, and `lat`/`lng` (WGS-84) only when the row has none;
   - restaurant: `tier`, `cuisine`, `price_local_pp`, `dishes`, `needs_booking`, `dietary_notes`, `duration`, `url`;
   - experience: `kind`, `duration`, `price_local_pp`, `needs_booking`, `booking_opens`, `provider`, `url`;
   - shop: `kind`, `what`, `hours`, `metro`, `url`;
   - hotel: `area`, `category`, `est_local_night`, `rating`, `booking_url`.
   Opening hours of a restaurant or an experience go in `notes`.
   The answer ends with the row's new `revision: <n>`: use that one for the next write of the row. **Every write of a hand-added row carries `--revision`.** Refused because the row changed since you read it: a person edited it while you researched. `plan get <id>` again, keep everything they wrote, work out again what is still empty, and set only that with the new revision. Never write without `--revision` to get past it.
3. Its photo, for every kind but a hotel: `/trip-itinerary`, "Photos". No photo that may be used: leave it without one.
4. **What you could not find stays missing, and the row says so.** Add one plain sentence to the row's `notes`, after what is there, in the trip's first language: "Not found yet: opening hours, price." A hotel row has no `notes`: name what is missing in the run summary instead. Never guess a value to fill a field.
5. **Only after `plan check` (`SKILL.md` step 7.1)**: `plan filled <id>:<change>:<revision> […]` for every option you worked through whose row has no error in the check, whether or not everything was found. `<change>` is the option's number in `quickAddChanges` as step 0.2 read it; `<revision>` is the row's revision after your last write of it (`plan set` printed it; `plan get <id>` when you wrote nothing). This clears "details coming" in Explore, and the next run does not start again.
   - The check names an error in a row you filled in: fix it (it is your write), check again, then say it is filled. Still failing: leave it unmarked, so the next run takes it up again, and say so in the summary.
   - An error in a row this run did not write does not hold your options back: mark them, and leave the draft unpublished as step 7.1 says.
   - Refused as changed (409): a person edited the row after your last write. Read it again, fill in what is still empty, and say it with the new revision.
   - Refused as not that option (404): the option was discarded and its id is another row now. Leave it; it is not on your list any more.
   - Leave an option unmarked when the research itself could not run (search was unavailable): the next run then tries again.

## Publishing

Step 7.2 decides as usual; filling in an option is a small change. When the draft cannot be published (another editor's work, or an error in a row this run did not write), leave it: people already see the option with the details you added, and the publish follows when the draft allows it. An option a person published before this run is the exception: people are shown it as published, so it keeps "details coming" in Explore until a publish carries what you added, even after `plan filled`.

## In the summary

Name each option filled in, what is still missing on it, and anything a person should look at (a likely duplicate, a clash with the profile).
