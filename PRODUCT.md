# Product

<!-- impeccable:product-schema 1 -->

_Product facts, first written on 2026-12-05 from the maintainer's answers and the repository's docs. It holds product facts only; how the app looks is in `DESIGN.md`. When this file and `docs/decisions.md` disagree, `docs/decisions.md` wins; fix this file._

## Platform

web

## Users

Built for a group of friends and family who travel together; it began as a personal project. Whoever hosts a copy decides who is invited. It is not sold, and accounts are by invitation only.

- **The traveler planning ahead comes first** (decided 2026-12-05). In the weeks before a trip they read the plan, react to options and prepare, typically on a laptop.
- **The same traveler on the trip uses a phone.** Planning on a laptop and travelling with a phone are equally important to get right (decided 2026-12-05): neither width is the lesser version of the other.
- **Some relatives are not comfortable with apps** (decided 2026-12-05). Plain words, text large enough to read, and nothing that needs explaining.
- **Owners** run a trip: they edit the plan, review what the assistant proposes, and manage the trip's people, settings and look.
- **Followers** are family and friends who follow a trip along without travelling on it.
- **A platform admin** (whoever hosts the copy) manages trips, people, looks and the place catalogue from the portal.

## Product Purpose

One app for many trips, where a trip is data: its plan, its people and its look. It replaces a copy of a repository per trip, so one fix reaches every trip and a new trip is created from the portal in minutes.

For the people on a trip, it makes three things possible (decided 2026-12-05):

- **One plan everyone trusts.** One current plan for the whole group, with each fact kept in one place, so nobody works from an old message or copy.
- **The assistant does the legwork.** The trip's assistant, shown as Robotita, turns ideas, links, videos and booking emails into plan changes, so the owner reviews rather than types.
- **The trip is its own place.** Each trip has its own address and its own look, and afterwards its journal and keepsake are worth returning to.

## Positioning

Not a product, so there is nothing to sell against. What it does that a shared document, a group chat or a free trip planner does not is the three points above, for a group that already knows each other.

## Operating Context

- **One engine, many trips.** One deployed build serves every trip. Each trip is at its own subdomain and brings its own theme: colours, fonts, backdrop, drawing and seal are trip data, chosen from a shared gallery or made for that trip.
- **The portal is called Travelisto and names no trip.** It holds sign-in, a person's own trips and the trips they follow, creating a trip, admin, help and feedback, in Travelisto's own look. Nothing about one trip (a name, place, person, currency or language) is written into the engine's code, interface text, sign-in pages or emails.
- **A trip has phases:** planning, the trip itself and afterwards. The home page changes with the phase. A finished trip is archived and becomes read-only.
- **Poor signal is normal on a trip** (decided 2026-12-05). Pages must stay usable offline or on a slow connection, and say clearly when something is waiting to send.
- **Languages:** the interface comes in English and Mexican Spanish, and a trip offers one or both (a new trip starts with English until a native speaker has read the Spanish). Translating a trip's plan needs the assistant; without it the plan shows as written. A language with no interface catalogue cannot be chosen yet.

## Capabilities and Constraints

- **Traveler pages:** home, itinerary and each day, map, prepare, budget, spend, bookings, ideas, journal and keepsake.
- **Trip documents** (decided 2026-12-08, roadmap phase F): PDFs an owner or traveler prepared for the travelers to read, such as a packing guide or an airport walk-through. Each has a title and a file per trip language, is for every traveler or named ones (never followers), is read inside the app, is kept on the phone for no signal, and is found from Home, More, the laptop sidebar, search and its Prepare topic.
- **Unavailable hours** (decided 2026-12-09, issue 73): on a trip that turns them on (asked when the trip is made; an owner's setting), each traveler marks the hours they can't join, such as work, in the trip's own time zone, and an owner can enter them for any traveler. A day page has one small button and the day's hours as chips; every block is listed by day on a page of its own. Never shown to followers.
- **Deciding together:** people react to options, approve proposals and choose in a group decision. Interface text never says "vote". An option decided against is kept as rejected, with its reason and date.
- **Roles:** owner, traveler and follower per trip; permission to create trips and platform admin per account.
- **The assistant** runs as a Claude Code routine on the host's own Claude subscription (optional) and writes through the same checked Trip API as people do. It is shown as Robotita, the same on every trip.
- **Dates** are ISO and times are 24-hour in the trip's own time zone.
- **Currencies** belong to the trip: its travelers' home currencies and its destinations' currencies, set when the trip is made, and any traveler can add another later (decided 2026-12-05; built in roadmap D.3, `docs/decisions.md`). Prices can be shown only in a currency with a daily exchange rate.
- **Photos record where they came from:** a photo of a place shows its credit and links to its source page.
- **Left out on purpose** (`docs/development/architecture.md` → Left out): payments, analytics, uptime monitoring, an App Store app, and more interface languages than a real traveler needs.

## Brand Commitments

- **Name:** the portal and the sign-in pages are "Travelisto" (English "travel" and Spanish "listo", ready, joined on the shared "l"). A trip is known by its own name, in its own look.
- **The assistant** is "Robotita" in every trip and every language.
- **No eyebrow text, anywhere** (decided 2026-12-05): no small, spaced-out, upper-case label over a heading or a list. The heading says it, in sentence case. `app/scripts/no-eyebrows.test.ts` enforces it.
- **Words:** one name per destination and one word per decision (react, approve, choose).

## Evidence on Hand

- Made-up trips for development and screenshots, at real places with made-up people: `fixtures/trips/`. A real trip's plan never goes there.
- The gallery of trip looks and the portal's own theme: `app/src/shared/theme-presets.ts`.
- Email mock-ups: `docs/development/emails/`.
- There are no testimonials, usage figures or customers, and future work must not invent any.

## Product Principles

1. **The trip is data; the engine is neutral.** Anything that belongs to one trip comes from that trip's data, its look included.
2. **Laptop and phone are both first.** Planning happens on a laptop and travelling on a phone; a page is not done until both are right.
3. **Plain enough for the least app-savvy relative.** If a page needs explaining, the page is wrong.
4. **The plan is the one source of truth.** Every page shows the current plan and says where a fact comes from; nothing is a second copy.
5. **Never leave someone guessing on a bad connection.** What is saved, what is waiting to send and what failed are always told apart.

## Accessibility & Inclusion

- Readable by relatives who are not comfortable with apps: plain words and text large enough to read (decided 2026-12-05).
- Usable offline or on a slow connection during a trip (decided 2026-12-05).
- **Not decided:** a formal standard. The maintainer was offered "WCAG 2.2 AA in every theme" and "main actions reachable with one hand on a phone" on 2026-12-05 and chose neither as a rule that must always hold. They are good practice, not commitments; ask before treating either as a requirement.
