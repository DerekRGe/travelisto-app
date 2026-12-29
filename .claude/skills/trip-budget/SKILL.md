---
name: trip-budget
description: Add or update one trip's budget estimate lines through the Trip API and link each line to the item it costs. Use when costs are estimated, a hotel, leg or activity is chosen, or someone asks about spending.
---

# Update the budget

Commands run from `app/` on a claimed run (`.claude/skills/trip-README.md`, which also says a run never edits a skill); `plan` is `npm run -s plan --`.

**What lives where.** The plan holds the estimates: one line per cost, linked by `item_id` to its hotel, experience, restaurant or transport leg. The app holds price quotes, bookings (what was actually paid, at the rate locked that day) and exchange rates, and the Budget page works out the totals live: each line counts at its booking's paid amount, else `actual_local`, else the item's latest quote, else `est_local`. So the plan never holds totals, rates, quotes or paid amounts.

1. Read the trip's currency (`settings.money.localCurrency`) and the profile's budget and style from `npm run -s agent -- context`, and the lines with `plan budget` (they print as `budget:<n>`).
2. Change a line: `plan set budget:<n> field=value …`. Add one: `plan add budget category=… item=… city=… est_local=… status=planned notes=…`. The server checks every field.
   - `est_local`: the estimate for the whole group, in the trip's currency. Converting from another currency: the newest rate the app shows, or today's central-bank rate, with its source and date in `notes`.
   - `item_id`: set it as soon as a line's item is chosen and one line clearly covers one item, so its quotes and booking reach the budget. Leave it blank for lumped lines (daily food, a buffer).
   - `actual_local`: only for a cost paid outside the app with no booking to attach it to.
   - `status`: `idea` or `planned`. A line shows as booked when its item has a booking.
3. When an assumption changes (nights, room type, food per day, a splurge), update the budget page's assumptions in plain words (`plan page budget/summary.md`, then `--file`): no totals or rates in it.
4. "How are we tracking?": the Budget page has the live total against the trip's target. For a rough check here, add up `est_local` with a short script, never in your head, and say that it leaves out quotes and bookings. A line that goes over the profile's threshold for a big change is the owner's decision (a proposal), not a direct edit.
5. `plan check`, then `plan publish --summary "Budget: <what>"` (not when `plan status` showed someone else's unpublished changes before you started).
