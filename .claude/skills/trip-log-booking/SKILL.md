---
name: trip-log-booking
description: Record a confirmed booking (flight, hotel, train, tour, ticket, insurance) in a trip's app and line the plan up with it, through the Trip API. Use when a traveler says they booked something or hands over a confirmation, outside a triage run.
---

# Log a booking

Bookings live only in the app: it marks the item booked, lists it with its cancellation deadline, and counts what was paid. The plan keeps no copy: no confirmation number, paid amount or `booked` status in a plan row. A booking is a fact: the plan follows it, with no vote.

Commands run from `app/`, on a claimed run or with `TRIAGE_TOKEN` (`.claude/skills/trip-README.md`, which also says a run never edits a skill). `tc` is `npx tsx scripts/triage-client.ts`, `plan` is `npm run -s plan --`.

1. **Collect the details**: the item's id (`plan find <name>`), who booked and who paid (roster ids or names, from `npm run -s agent -- context`), whose names are on it, provider, confirmation number, cost and currency, the date paid, and the free-cancellation date and terms. Never store a card or passport number, even in notes; tickets are attached to the booking in the app.
2. **The item must exist and be chosen.** New: `plan add <collection> id=… status=chosen …`. Still `suggested` or `shortlisted`: `plan choose <id>`; a hotel with its stay in the same write, `plan choose <id> check_in=<date> check_out=<date>` (the plan's schema refuses a chosen hotel without them, so always choose it with its dates in one write; the app shows a hotel as booked as soon as a booking is reported, before the plan has its dates, and only for that case does the plan fill the hotel's city nights from the decision), and `overnight` on each of its nights' days (step 4). A place to stay, flight or car hire must first be on its booking prep task's `items` (`plan set <task id> items="… <id>"`).
3. **Record it.** Write `"$SCRATCH/booking.json"`:
   ```json
   { "user": "<who paid: roster id or name>",
     "booking": { "target_id": "<item id>", "provider": "…", "confirmation_ref": "…",
                  "cost": 0, "currency": "<code>", "paid_on": "YYYY-MM-DD",
                  "cancel_by": "YYYY-MM-DD", "cancel_policy": "…", "notes": "…",
                  "client_key": "log-<item id>-<transaction id>" } }
   ```
   Then `tc book "$SCRATCH/booking.json"`.
   - `user` is who paid; Settle up credits them, so never also add it as a spend. Someone else's card: add `paid_by`.
   - Covers only some of the item's travelers: `travelers` names them. A hotel, tour or table for everyone: `"travelers": "all"`.
   - A cutoff with a time: `cancel_time` (24-hour) and `cancel_tz` (the IANA zone the terms mean). Date only: leave both out. Never guess.
   - Paid on arrival: `"cost": 0, "is_deposit": true, "total_cost": <the full price>`, and `paid_by` = who will pay; `due_on` if the card is charged on another day. Never `cost: 0` alone.
   - A deposit: `is_deposit: true`, `cost` = cash paid, `total_cost` when known.
   - Card charged in another currency: `charged_amount` and `charged_currency`.
   - One ticket for several items (out and home): one `book` per item; the whole cost on the first, none on the others ("Cost is on <first item>" in notes). `book` lists other items still to book on the same day: book those too if this booking includes them.
   - `client_key` makes a retry safe: keep the same payload and key when retrying; a new report or instalment gets a new key. A separate payment gets its own `payment_id` (`new:log-<transaction id>`); the same `payment_id` on two reports means one payment (a correction).
4. **Line the plan up** (no proposal):
   - The row: real numbers and times (`plan set`): `segments` for a flight (one per flight, airports, terminals, local times, `+1` for a next-day arrival), `check_in` and `check_out` for a hotel, `depart_time`/`arrive_time` for a train or ferry. Split a shared row only if someone on it already booked different details.
   - The days (`plan day <date>`, edit, `plan day <date> --file …`): booked times and places; titles lead with the place, never "(booked)". If a number, time or date changed, sweep for the old one and retire it (`/trip-itinerary`, "After any change").
   - Practical notes (terminal, luggage, seat class) on the matching page (`plan page logistics/<topic>.md`), never the confirmation number.
   - `plan check`, then `plan publish --summary "<what was booked and what moved>"` (unless `plan status` showed someone else's unpublished changes before you started: then leave it in the draft and say so).
5. **Changed or cancelled**: cancelled: `tc cancel-booking <booking id> <user> <confirmation_ref> "<reason>"`. Rebooked: `{ "user", "confirmation_ref": "<old ref>", "booking": { …the new one… }, "note": "…" }` and `tc supersede-booking <old id> <file.json>`. The confirmation number must match (the server checks). The old booking stays as history; its payment counts until a received refund reduces it. Then line the plan up again (step 4).
6. To see what is booked: `tc bookings` (`--all` adds cancelled and replaced ones).
