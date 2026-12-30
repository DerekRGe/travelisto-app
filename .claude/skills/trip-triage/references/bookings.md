# Triage: bookings and booking emails

For `SKILL.md` step 4. Commands run from `app/`; `tc` below is `npx tsx scripts/triage-client.ts`, `plan` is `npm run -s plan --`.

## Bookings

The Worker's timer already lines up a booking with no judgment in it (the item chosen, a hotel's nights given, published, the booking marked done), so `bookings` lists what is left: one with notes, one covering only part of the party, a clash, or a change that would fail the plan's checks.

For each item of `bookings` (made or corrected in the app; already final there):
- The item's row still `suggested` or `shortlisted`: `plan choose <id>` (booking is a decision). A hotel is chosen with the booked stay's dates in the same write, `plan choose <id> check_in=<date> check_out=<date>`, and each of its nights' days gets `overnight=<id>` (`plan day`): the app shows it booked at once, and without them no night sleeps there. A place to stay, a flight or a car hire must be on its booking prep task's `items` first (`plan set <task> items="… <id>"`), or the check fails.
- The booked details differ from the plan (flight or train number, times, date, station, hotel dates): change the plan to match, with no proposal. Row fields with `plan set` (`number`, `depart_time`, `arrive_time`, `segments` for a flight, one per flight with airports, terminals and local times; `check_in`, `check_out` for a hotel), then the transfers that hang off it and the affected days (`plan day`). Note in `notes` that the times come from the confirmation, with its date. A hotel's row has no `notes`: its check-in and check-out times go on that day's stop (`plan day`), and in the booking's `notes` when you log it from an email. A booking already in the app is not edited for them.
- Who it covers: its names, matched to the roster, against the item's party (`booking_parties`, else all it is for). Part of it: `travelers` names them; the rest stay to book. A shared transport row nobody else booked follows the first booking; if someone already booked different details, split the row (a new row for these travelers, `status=chosen`, the same `source`).
- Only when the booking cannot become the plan (outside the trip's dates, matches nothing, clashes with another traveler's booking) does it go to the owner. The booking itself stays logged.
- Ack `{ "id": "<booking id>", "version": <its version> }` in `bookings_synced`, changed or not.

`cancelled_bookings`: undo what the plan took from it (or line it up with the replacing booking), then ack its id and version. Cancelling or replacing from an email: `tc cancel-booking <id> <user> <confirmation_ref> "<reason>"` or `tc supersede-booking <id> <file.json>`. Act only when its confirmation number matches an active booking (`tc bookings`, server-checked); else leave it for the owner. Never delete a booking.

## Booking emails

Each email has `user` (who forwarded it), `subject`, `body`, and `files` (stored tickets).
1. **Open the files**: `tc file <file id>… --out "$SCRATCH/files"`, then read each PDF or image. The ticket beats the email text. Delete the folder before the run ends; never quote or upload the files.
2. `[ingest-incomplete]` at the end of the body: some tickets never arrived. Log the booking anyway; say which are missing and ask the traveler to forward them again, in the ack's `result`: the traveler reads it in the app's Emails tab.
3. Match it to an item by name, date and city (a flight matches its row by route and date even when numbers or times differ).
4. Ack it in `emails_synced` with a `booking`, which records it in the app as made by whoever forwarded it:
   ```json
   { "id": "em-…", "result": "Logged: <what>, <date>, ref <ref>", "target_id": "<item id>",
     "booking": { "provider": "…", "confirmation_ref": "…", "cost": 0, "currency": "<code>", "paid_on": "YYYY-MM-DD",
                  "cancel_by": "YYYY-MM-DD", "cancel_policy": "…", "travelers": "…", "notes": "…" } }
   ```
   `cost` is cash charged, with currency; points go in `notes`. Pay on arrival needs `"cost": 0, "is_deposit": true, "total_cost": <price>` and `paid_by`. Timed cancellation cutoffs use known `cancel_time` (24-hour) and `cancel_tz` (IANA). A time or zone the confirmation does not state stays unset: never guess one. One ticket for several items: cost goes on the first; `more_bookings` get their own `target_id` and no cost. Use `paid_by` for someone else's card. Only name travelers shown. Put `ticket_count` beside `booking` if shown. Book if the count matches named `travelers` or, when unnamed, the expected party size. On mismatch, ack without `booking` and ask who is covered, in `result`.
5. Not a booking, or no match: ack it with a `result` saying so and no `booking`, and list it for the owner.
6. Copy only what the booking needs.
