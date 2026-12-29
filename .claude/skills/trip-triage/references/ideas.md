# Triage: ideas and comments

For `SKILL.md` steps 3, 5 and 6. Commands run from `app/`; `tc` below is `npx tsx scripts/triage-client.ts`, `plan` is `npm run -s plan --`.

## Comments on a plan item

Fold facts (hours, room details, booking rules, dietary details) into the row's `notes` or the matching field, crediting the person by name and date. Opinions change nothing. A suggestion that fills a slot, adds a stop or moves a day is a change request: "New ideas" below, 3.

## New ideas

Ack each new idea `triaging` first. Then:

1. **Is it about this trip?** Decide from the free signals first (title, text, link caption) before spending anything on a video.
   - In a place on the route (destinations with status `chosen`): handle it by type.
   - Off the route but in the trip's country: add it `suggested`, noting it is off the route; ack `done`.
   - Not this trip, but a tip carries over (packing, money, phone, entry): keep only the tip (a prep tip or day note); ack `done`, saying where it went.
   - Nothing to do with this trip: decline at once with a kind note; no research, no credits.
   - Can't tell, or the sender names a use you can't see: ask the group.
2. **Give a link idea a real title and type** in its ack (`title`, `type`), never "Link from …".
3. **By type.**
   - Video (TikTok, Instagram, YouTube): `/trip-video-transcript`. A video the cloud cannot read is acked `needs-local` (note: "This video is waiting to be watched.").
   - Restaurant, experience, shop, hotel, place: research it (official site, reviews, hours, booking window, price level, distance from where the trip stays). Check the profile (food rules, mobility, hard no's, style). Dedupe with `plan find`. Add it with `plan add <collection> … status=suggested source=<idea id> source_type=<tiktok|instagram|youtube|blog|idea> source_url=<link> suggested_by=<account id> added_on=<idea date>`. Then its photo, with its source page and credit recorded (`/trip-itinerary`, "Photos"); a traveler's own photo link in the idea comes first. A shop never gets a time of its own: it joins the nearest shopping block on a day.
   - Change request, "Suggest a change", "Add to <day>": `/trip-itinerary` (detail days). Sized by `references/proposals.md`, "Big or small".
   - Getting-ready tip (entry, apps, money, phone, health, packing, getting around): dedupe with `plan find`; something to do → `plan add prep-tasks …` (`who=all`, or the account ids of the travelers it plainly applies to alone, joined with `+`: one nationality's entry permit, one person's check-in or medication; when unsure, `all`, and the group corrects it in the app), something to know → `plan add prep-tips …` (title up to 60 characters, body one or two sentences). Guide pages change only for an official fact with its source and date.
4. **Ask a question** (ack `question`, the question in `resolution_note`): one specific question answerable in a sentence, never naming one person. It goes first to whoever added the idea (`question_for: "sharer"`, the default); they answer it, or tap "Ask everyone" to send it on (decided 2026-12-14). Send `question_for: "group"` only when the answer would change the day plans: a day's stops, times or who goes. The engine makes it `group` itself when the author is no longer a traveler. One different follow-up question on the same idea is allowed after an answer (never the same question again); it starts with the author again, so say `group` again only when it changes the day plans. The author's reply alone is enough to act on a `sharer` question: do not wait for others. Answers come back as `replies` (`SKILL.md` step 3).
5. Anything turned down is `plan reject <id> --reason "…"`.
