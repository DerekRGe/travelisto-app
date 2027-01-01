# The made-up trips' photos

The trips in `fixtures/trips/` show real photos of their real places (issue 43), so a review, a screenshot or a new contributor sees the app as a real trip looks. This page says how the photos are kept, and why that way.

## How it works

| Step | Where |
|---|---|
| One WebP a photo, at most 1,024 px and 110 KB, is in git | `fixtures/photos/<hash>.webp` |
| Each trip says which place shows which photo, with its source page, credit, licence and date | `fixtures/trips/<name>/data/images.csv` |
| `npm run preview:local` makes the three sizes the app asks for and puts them in the local file store | `app/scripts/fixture-photos.ts` |

The local file store is the R2 that comes with Wrangler (Miniflare): a folder on your machine (`app/.wrangler/`), with no account, no network and no container. `npm run db:local` fills the one `npm run dev` uses. A preview that was started before the photos were added keeps its trips' plans as they were: `npm run preview:local -- --reset` puts the fixtures' plans, photos included, back.

The browser tests do not use these photos. They need one photo that loads, one that never does and places with none, the same on every run, so `app/e2e/prepare.ts` makes its own.

## Adding one

From `app/`:

```sh
npm run fixture-photos -- add "File:Some photo.jpg" osaka-days:os-castle
npm run fixture-photos -- check
```

The name is the file's on [Wikimedia Commons](https://commons.wikimedia.org). One photo can be given to several places. The command refuses a photo that is not CC0, CC BY, CC BY-SA or public domain, makes the small WebP, and writes the record.

- **Look at it first.** It is the place itself, not a look-alike, and nobody who did not choose to be in public view is its subject.
- **An invented restaurant, shop or hotel has no photo.** A photo of a real one would say something false about it. They show their icon, as about one place in five does on a real trip.
- Delete a photo no trip shows any more: `check` names it.

## Why it is safe in a public repository

Pictures are files nobody can read in a pull request, so the folder is held to rules a test checks (`app/scripts/fixture-photos.test.ts`).

- **No archive.** A zip of photos saves nothing, because a WebP is already compressed. It would also hide what changed, turn every change into a whole new copy in the history, and ask every machine to unpack a file somebody else made.
- **Every picture is made again.** `add` decodes the original and writes a new one, which drops its metadata (a phone writes where a photo was taken) and anything hidden in or after it.
- **A file's name is its content's hash.** A picture changed by hand fails the check, and the same picture is never stored twice.
- **The check opens every file.** It must be one whole still WebP with nothing after it, no metadata, within the size limits, and shown by a trip with a complete record. Anything else in the folder, an archive included, fails.
- **The total is capped at 12 MB,** so a clone stays quick.
- **Only openly licensed photos.** The check reads each row's own licence, credit and links, whoever wrote the row, and that it names a place in the plan. This repository hands its files on to everyone, whatever `PHOTO_RULE` a deployment uses for its own trips.

Building a deployment does not include these photos, and nothing serves them but a local preview.

## What a container would add

Nothing here needs one. A container for the preview was considered, because a local R2 was thought to need it. It does not, and a container would make the first start slower and live reload less reliable on a Mac.

## How bare is a real trip?

Measured on 2027-01-01, on the plans of two finished real trips, before any change:

| | Trip one | Trip two | The made-up trips |
|---|---|---|---|
| Stops that should show a photo | 31 | 49 | 129 |
| of them, with one | 23 (74%) | 41 (84%) | 0 |
| Days with at least one photo | 6 of 6 | 11 of 14 | 0 of 68 |
| Places on no day, with one | 43 of 55 (78%) | 63 of 95 (66%) | 0 |

So real trips are not bare. The made-up ones were, and they are what reviews looked at. Nearly all the gaps on the real trips' days are restaurants, cafes and shops: no openly licensed photo of most of them exists, so the way to fill one is for somebody on the trip to take it. Where no assistant runs, the trip's owner sees those places listed in Edit plan.
