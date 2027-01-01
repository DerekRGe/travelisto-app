# Fixture trips

Made-up trips at real places, one for each shape of trip (decided 2026-12-17, roadmap O.16f). The places, coordinates, time zones, currencies, distances and climate are real; the people, the bookings, the hotels and most restaurants and shops are invented (a famous one may be real when it has an openly licensed photo). A closure, a holiday, a sunset or a journey time in a plan is what a traveler would really meet on that date. A real trip's plan never goes here, and `npm run trip-neutral` checks that none does.

| Trip | Shape | What it is |
|---|---|---|
| `lisbon-porto` (primary) | many cities | Six days in Portugal (Lisbon, Sintra, Porto) at the start of a trip from Melbourne to Portugal and Spain: flights in from Dubai and on to Madrid, a hire car, three places to stay |
| `portugal-spain` | many cities | The full three weeks from Melbourne (spring 2028): Lisbon with a day in Sintra, Porto, Seville, Granada, Madrid and Barcelona; flights via Doha, trains between the cities, six places to stay |
| `osaka-days` | one base | Eight nights in one Osaka hotel (Toronto via Tokyo) with day trips by train to Kyoto, Nara and Kobe; places named in Japanese too |
| `southwest-loop` | road trip, long | Seventeen nights by hire car from Los Angeles through eleven desert towns, across Pacific, Arizona and Mountain time, flown in from Toronto |
| `great-ocean-road` | road trip, short | A Labour Day long weekend in 2028: Melbourne to Lorne, Port Campbell and home inland in our own car, with fuel and parking in the budget |
| `calgary-visit` | visitors | Ten days in Calgary in July 2027: two visitors fly in from Mexico City and Sydney to stay at the hosts' home (the base, no hotel), with a day in the badlands and one night in Banff |

Each shape the maintainer asked for has one (2026-12-17). Another is added as data only, no code change: see Adding one, below.

## Which trip the checks read

`index.json` lists every trip. Exactly one is `"primary": true`: it is the plan every check reads by default (the unit and Worker tests, the browser suite's sandbox, `npm run content`), through `FIXTURE_ROOT` in `app/scripts/content-root.ts`. `TRIP_CONTENT_ROOT` still overrides it. Moving the primary flag to another trip changes what hundreds of tests read: do it only on purpose, and run the whole suite.

A test that needs another trip asks for it by name:

```ts
import { fixtureRoot } from "../scripts/fixture-trips"; // the path from your test
import { readTripSettings } from "../scripts/content-root";

const root = fixtureRoot("osaka-days"); // its plan folder; throws for a name the index does not list
const settings = readTripSettings(root); // its trip.json, checked
```

To build or check one by hand: `TRIP_CONTENT_ROOT=../fixtures/trips/<name> npm run validate` from `app/`.

`npm run preview:local` seeds every trip in the index, each as its own trip with the sample accounts as its members: the primary at `http://localhost:<port>/`, every other at `http://<name>.localhost:<port>/`, its plan put in through the Trip API and published the first time (a restart keeps the plan, and the draft edits in it, of a trip that already has one; `npm run preview:local -- --reset` puts the fixtures' plans back; a trip whose plan the Worker refuses stops the start with its error). The Preview tools bar switches between them (Trip), keeping the account chosen in the bar.

## What a fixture trip holds

A folder `fixtures/trips/<name>/`, a whole plan folder as the content build reads it (copy `lisbon-porto` and change it):

- `trip.json`: the trip's settings (`app/src/shared/trip-settings.ts`). Dates far enough ahead to stay in the future; the real time zone; the currencies of the travelers' homes and of the countries; `map.countryBounds` around the countries the trip is in; `weatherCities` and `climate` for each town, with plausible numbers for the season; `cityZones` and `airports` for every place a leg starts or ends outside the trip's own zone. A `storagePrefix` no other fixture uses.
- The plan: `data/*.csv` (destinations, restaurants, experiences, shopping, transport, places, prep tasks and tips, aliases, retired facts, change sets), `research/hotels/options.csv`, `itinerary/days/<date>.md` for each day, and the pages (`trip/`, `itinerary/`, `logistics/`, `packing/`, `budget/`, `research/`). A shape covers the parts of the app it exercises: travelers and followers, bookings, budget across currencies, ideas, the journal.
- `data/images.csv`: which place shows which photo, each with its source page, credit, licence and date. The pictures are in `fixtures/photos/`, added with `npm run fixture-photos -- add`; never write a row by hand (`docs/development/fixture-photos.md`).
- People: person fields name the sample accounts by id (`seed-alex`, `seed-blair`, `seed-casey`, `seed-mum`; `app/src/test/seed-people.ts`). Never a real person's name.
- `theme.json`: the trip's own look (`Theme` in `app/src/shared/theme.ts`), seeded onto it by `app/scripts/trip-seed.ts`. Each trip shows a different way to customise one: its own light and dark colours, its own heading and body font, a backdrop tile and a drawing with its emblem made for its place (`backdrop: "own"`, `hero: "own"`). `app/scripts/fixture-trips.test.ts` refuses a look that repeats another trip's or a gallery look's accent, heading font, backdrop or drawing. Draw it and look at it with `npm run agent -- look-preview ../fixtures/trips/<name>/theme.json --out <dir>` (the `trip-look` skill says how).
- `preview.json` (optional): what the local preview writes into the trip through the Trip API, each part optional: `idea` (`as`, `title`, `body`), `booking` (`as`, `target_id`, `provider`, `confirmation_ref`, `cost`, `currency`, `paid_on`), `journal` (`as`, `body`) and `document` (`as`). `as` is a sample account's email. The shape is `PreviewSamplesSchema` in `app/scripts/preview-content.ts`.

Every destination, place to stay, stop, leg end and weather town has coordinates on land in the place it names. `app/scripts/fixture-places.test.ts` checks each against a box for that place in `place-boxes.json` (and, for the trip's own towns, against `map.countryBounds`): add a box for each new place, kept to the city or area itself.

## Adding one

1. Make the folder and its files as above, with a `name` of lower-case letters, digits and hyphens (it becomes `<name>.localhost`).
2. Add it to `index.json` with its `shape` and a one-line `summary` (`app/scripts/fixture-trips.ts` checks the index).
3. Give it a `theme.json` of its own, and photos of its real places (`docs/development/fixture-photos.md`).
4. Add a box to `place-boxes.json` for every place it names.
5. From `app/`: `TRIP_CONTENT_ROOT=../fixtures/trips/<name> npm run validate`, `npx vitest run scripts/fixture-places.test.ts scripts/fixture-trips.test.ts`, and `npm run trip-neutral`. Then `npm run preview:local` and open it from the Trip switch: every page its shape uses should have something on it.
