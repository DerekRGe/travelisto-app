---
name: trip-itinerary
description: Draft or revise one trip's route and day-by-day plan through the Trip API - two or three route sketches, then the chosen route's days, stops, options and legs - balancing travel time, weather and the trip's profile. Use when choosing a route, adding or dropping a place, or detailing or changing days.
---

# Build or revise the itinerary

Commands run from `app/` on a claimed run (`.claude/skills/trip-README.md`, which also says a run never edits a skill); `plan` is `npm run -s plan --`.

## Read first

`npm run -s agent -- context` (settings: dates, time zone; profile: pace, bases, lodging, car or tours, mobility, must-dos, hard no's, departure cities; roster; group rules; phase). The plan: `plan days`, `plan page` (research pages, decisions), `plan find <place>`. Bookings: `npx tsx scripts/triage-client.ts bookings`; booked items do not move.

## Rules

- **Dates** inside `settings.dates` (start to end); count real nights. Times are 24-hour in the trip's time zone.
- **Pace from the profile.** Without one: at least two nights per base, travel days kept short with stops, and a light first day after a long flight.
- **Routing**: a logical path with no backtracking; consider arriving at one gateway and leaving from another. Note what sells out on the trip's dates and the long or slow legs.
- **Benchmark before committing a route**: the public itineraries of three to five tours of similar length (premium and mid-range), with nights per place, transport and standout experiences, source and date. A sanity check, not a template: tours move faster than independent travel.
- **Never delete a decided-against option**: `plan reject <id> --reason "…"`.
- **Big changes go to the owner** (places, nights, dates, flights, the order of days, a hotel, anything booked, or over the profile's threshold for a big change): write them as a proposal (`.claude/skills/trip-triage/references/proposals.md`, "Big or small"), do not apply them.

## Modes

**Route sketches** (no route chosen; the kickoff). Two or three routes, each a table: place, nights, how you get there and how long, with pros and cons against the profile and a recommendation. They go to the owner as one group decision change set with an option per route (`plan propose <id> --file …`, `options` with `id`, `title`, one-sentence `summary`).

**Commit a route** (an option was chosen). Destinations `chosen` in order (`plan set <id> status=chosen order=<n>`; a destination's dates and nights come from the days once they are written, so do not set them, and ignore what an older row still holds), transport legs (`plan add transport …`), lodging options (`plan add hotels … status=suggested`), a dated line in `trip/decisions.md` (`plan page`), then the days.

**Detail days.** One day per date: `plan day <date>` prints it (front matter and text); edit and write it back with `plan day <date> --file <file>`. The server checks every field.
- Front matter: `date`, `city` (where the day ends: a travel day belongs to the next place), `overnight` (the hotel's id, on every night we sleep in it, from the check-in day to the night before check-out; a chosen hotel's `check_in` and `check_out` say the same nights), `status`, `stops`. `summary` is optional: the app lists the stops without one, so write it only for what they do not say (one line, under about 55 characters). Do not write `weather`: people no longer see it in the form. Write `hero` (the id of the item whose photo heads the day) only when the first sight's photo is the wrong one.
- **Say each thing once.** The stops are the plan. The title, a summary or the text that repeats them goes wrong when a stop changes, so after changing a day's stops, read its title, summary and text and correct or remove what no longer fits.
- **A stop is a place**: a sight, a meal, a check-in, a hire desk, the airport for a flight. A drive, ride or walk is never a stop: it is the `travel` of the stop it leads to, in plain words ("Drive about 45 min (62 km)"), with the leg's transport row in that stop's `travel_ref`.
- **A chosen journey is on every day it covers.** A chosen flight, train or ferry (not a drive or transfer) needs a stop with its `ref` on each day from its `date` to the day it lands (the later of `arrive_date` and a `+N` written on a segment; write one when it lands on a later day), inside the trip's dates. A day spent in the air with no landing gets a continuation stop such as "In flight" with that `ref`. `plan check` and publish list each journey's missing dates; fix them or reject the row.
- Each stop has `time`, a short `title` led by the place (the map labels pins with about three words; `label` when it must stay long), `kind`, `ref` to its row, and `notes` for detail. `end` for a planned length; a row's `duration` when a source says how long it takes.
- **Shopping is a block**: one stop with `time`, `end` and `refs` (shops within a short walk of each other), never a time per shop.
- A stop's row must exist (`plan add …`), and its `date` must be a day that has it. Every new sight, meal or activity gets a row; anything dropped from the plan is rejected, not deleted.
- The day's text is optional and holds only what the stops do not: tips, a backup plan for bad weather, booking needs.
- **Travelers change days on the day itself.** Its title, summary and any stop, within the group rule (`group_rules.stop_edits`), past days included, live at once. `plan day <date>` prints the draft's day, and beside it the changes that are live and not in it yet: plan around them, and do not undo, "correct" or copy them in. The app writes them into the plan once the day is over.

## Photos

Every new sight, meal, activity, shop or area row, and every new stop, gets a photo in the same run. `images` is `npm run -s images --`: it writes the draft's photo rows (people see them once the draft is published) and uploads the files.

**The deployment's photo rule decides which photos you may add** (`PHOTO_RULE`, roadmap O.9). `images missing` prints it on its first line (`Photo rule: open` or `Photo rule: credited`). A photo already stored stays whatever the rule; the rule is about what you add.
- **Under `open` (the default): only an openly licensed photo.** First `images auto <id>…` with the ids of the rows you added, never `--all` (it takes, for each of them with no photo, the first Wikimedia Commons photo whose licence permits reuse with attribution: CC0, CC BY, CC BY-SA or public domain, and records its licence, author and credit). For a place it found nothing good for, `images find <id> --sheet "$SCRATCH/<id>.jpg"`, judge the sheet (★ curated first; never by file name), then `images add <id> "File:…"` or `openverse:<n>`: it brings its licence. **Never store a photo that is merely credited** (a venue's or a guide's photo with no open licence): `images add` refuses one, and so does the server. A place with no openly licensed photo keeps none; travelers can add their own from its sheet.
- **Under `credited`: pick the best professional-looking photo of the place itself**, wherever it is published: the venue's own site or its official social page first, then reputable guides and press, then others. Never skip a place because no openly licensed photo exists, but take an openly licensed one when it is as good (`images auto`, `images find`).
- **Every credited photo records its source page, its credit and the day it was found** (`credited` only). `images add <id> <page>` takes the page's share image, credits the site and records the page and today. For an image address: `images add <id> <image> --source <its page> --credit "Photo: <site or photographer, as the page names it>"`. The server refuses a row without all three.
- A traveler's own photo link in the idea (a page, a `share.google/…` link, or an image), under `credited`: `images add <id> <link>`; an image's own address is never its source, so give it `--source <its page>` and `--credit` as above (the tool refuses it otherwise). Under `open`, reply that they can add their own photo from the place's sheet ("Add your own photo").
- Open the photo before adding it, and each one `images auto` added: a wrong one comes off with `images remove <id>`. **Never**: a look-alike or another branch; a picture behind a sign-in or a paywall; one whose subject is a private person; an image shown from another site's address (`images add` stores the trip's own copy); a photo a traveler uploaded, replaced or copied to another place without being asked.
- A brand's store with no photo of the place: its logo (`images find <id> --logo`, then `images add <id> "File:…" --logo`). A flight or train: its operator's logo (`images share <id> <id with the logo>`, or `--logo --symbol left|right` for a new operator).
- Transfers, drivers, airports and hotel check-ins get none; nor does a place no photo of which can be found (the app shows an icon).
- Finish with `images missing` and `images audit` (remove what audit lists with `images remove <id>`).

## After any change

- If a date, time, place, night count or flight moved, sweep for the old values: `npm run -s dates -- <old date> <old flight number> "<old words>"` lists every line of the draft that still says one (a date in any form). Fix each line, or end it with `<!-- history -->` when it is a record on purpose. Then retire the old value so it cannot come back: `plan retired <value or /regex/> --reason "<what is true now>"` (`--unless "/was|instead/"` for lines that explain the change). An item with another name people use: `plan alias <id> "<name>"`.
- Compare with the budget (`/trip-budget`) and the bookings; flag anything that no longer matches.
- `plan check`, then `plan publish --summary "<what changed>"` for changes applied directly (not when `plan status` showed someone else's unpublished changes before you started).
