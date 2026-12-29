---
name: trip-look
description: Make the whole look for one trip - its colours and fonts, a backdrop pattern and an emblem drawn for its place, and a seal - or suggest a gallery look, plus an icon made by the image model, as a proposal only the owner decides. Use in the kickoff of a new trip, when the owner asks for a new look, or when the owner declined an icon with words for the next try.
---

# Suggest a look

Commands run from `app/` on a claimed run (`.claude/skills/trip-README.md`, which also says a run never edits a skill); `plan` is `npm run -s plan --`. Claude never sets the look: the owner opens the suggestion in the app's picker and saves it, or declines it.

## Read first

- `npm run -s agent -- context`: the trip's name, its places (`settings`), `profile` (interests, style) and `look` (the current one).
- `npm run -s agent -- call GET /api/triage/themes` (the saved claim's token; a fresh shell has no `$TRIP_RUN_TOKEN`): the gallery's looks with their themes, and the fonts, backdrops, drawings (`heroes`) and palette roles a look may use, and `art`: the format and limits of a look's own backdrop and drawing. Nothing outside these lists and limits is accepted.
- For the drawing style, read `app/src/shared/brand-art.ts` (the built-in drawings `ridge` and `cloud` and their marks) and `app/public/motifs/*.svg` (the built-in backdrops), and the made-up look in `app/src/test/own-art-look.ts`.

## Choose

1. **For a new trip (the kickoff), make its whole look**, its own art included (below). For a later request, a gallery look by id is fine when one suits the place and the profile and the owner did not ask for something new.
2. **Colours and fonts.** Start from the gallery look closest in feel and change it:
   - eight colours per mode (`paper`, `surface`, `ink`, `muted`, `line`, `accent`, `positive`, `highlight`) for light AND dark; dark is its own palette (a lighter accent, a dark card), not an inversion;
   - colours drawn from the place (its landscape, its materials, its signage), restrained: one accent, quiet paper;
   - a heading and a body font from the list;
   - a seal of two or three capital letters for the trip (A to Z only), or none, so the logo shows the emblem.
3. **Its own backdrop and emblem** (`backdrop: "own"`, `hero: "own"`, `art`): see "Draw the art". When two attempts still look poor, use a built-in backdrop or drawing instead (`contours`, `lattice`, `ridge`, `cloud`, `none`) and leave that piece out of `art`.
4. **Check it**: `npm run -s agent -- call POST /api/triage/themes/check --body <theme.json>` (the theme saved as a file in `$SCRATCH`). `ok: false` lists what to fix (contrast, or a path or number the art may not hold); fix it and check again. Never propose a look that fails the check.

## Draw the art

Draw from the trip's place: its landscape (a coast, a ridge line, terraces), its architecture (roofs, arches, towers), its craft patterns (tiles, weaving, lattice) or its plants. Simple line drawings in the style of the built-in ones: a few confident strokes, round caps and joins, no fills except small dots, nothing that needs a label to be understood. No letters, flags, logos or people.

The format (`art` in `GET /api/triage/themes` gives the numbers):
- `art.hero.strokes`: SVG path data for the drawing in a 160×72 box, stroked at 2.2; `art.hero.dots`: a few `[cx, cy, r]` dots (stars, fruit, birds). It sits faint behind page titles and at full accent colour on Home, so it reads as one wide, low scene.
- `art.hero.mark`: the emblem, the same idea in the 64×64 logo tile (a rounded square from 2 to 62): shapes `{ "d": …, "paint": … }` or `{ "circle": [cx, cy, r], "paint": … }`, painted `glyph-fill` (a solid shape in the colour on the tile), `glyph-stroke` (a line in that colour, width `w`) or `tile-stroke` (a line in the tile colour, to cut a detail out of a solid shape). Bold and simple: it must read at 32 px. Keep it inside 8 to 56.
- `art.backdrop`: one repeating tile, `size` [w, h] in px, `paths` stroked at `width` (1 if left out). It sits at about 7% behind text, so keep it quiet and even: no focal point, no dense patches. It must join at its edges: a line leaving the right edge comes back at the same height on the left (draw it past both edges; the tile clips it), and the same top to bottom.
- Path data only: `M`/`m` first, then the path commands, numbers, spaces, commas, dots and minus signs. No exponents, no transforms, nothing else.

Steps:
1. Write the theme to `$SCRATCH/look.json`.
2. `npm run -s agent -- look-preview "$SCRATCH/look.json" --out "$SCRATCH/look"`: it checks the look like the Worker does and draws it as PNGs (no network): `emblem-light.png`/`-dark` (the logo at 256, 64 and 32 px), `hero-light.png`/`-dark`, `backdrop-light.png`/`-dark` (the pattern at its real strength behind a card, with a strong strip above) and `backdrop-seams.png` (nine tiles with their edges marked).
3. **Look at every PNG** (read the image files). Ask: does the emblem read at 32 px? Is any detail lost against the tile or cut by its corners? Do the drawing's parts meet where they should (walls on the ground, no stray ticks)? Does the backdrop join at the marked edges with no gaps or doubled lines, and stay quiet behind the card in both modes?
4. Revise and preview again: **at least one revision pass**, more if something still looks wrong. After two attempts that still look poor, fall back to a built-in piece (Choose, step 3).
5. Check it (Choose, step 4), then propose.

## Propose

One change set for the owner (`plan propose <id> --file <file>`), front matter:
- `decider: owner`;
- `look:` the gallery look's id, or the whole checked theme;
- `title`: "A look for the trip" or similar; `affects: []`; `backlog_ids` of any idea that asked for it.

Body: two or three sentences on why (the place, the mood, what the backdrop and the emblem show), in plain words. Then `plan check` and `plan publish`. The owner's card shows its swatches, its emblem and a sample of its backdrop, and "Open in the picker" (where the art is offered as "Made for this trip" beside the built-in ones); an approved look is already saved by the owner, so triage only archives the closed proposal.

## An icon

The app's icon on phones' home screens and in the browser tab is the seal tile until the owner chooses an image. The routine makes one with the image model; the Worker holds no image key and only stores, checks and serves it.

**When.** With the first look suggestion of a new trip (the kickoff), and again when the owner declined an icon proposal with words (its closed proposal's answers carry the owner's note): use those words. Not when the trip already has an icon the owner chose, unless they asked for a new one.

**Skip quietly** when no image key is set (`agent icon` exits 2 and says so: neither `GEMINI_API_KEY` nor `OPENAI_API_KEY`, or the key of the provider `IMAGE_PROVIDER` names is missing): propose the look without an icon and say so in the run's summary. At most **two** generations a run: each one costs money. A 402 means the service's credits are used up: stop, propose nothing, and say so in the summary.

**The prompt** (write it to `$SCRATCH/icon-prompt.txt`):
- one subject from the trip's place (a landmark's silhouette, a plant, an animal, a boat), never a person or a brand;
- bold, flat and simple, two or three colours, thick shapes: it must read at 16 px;
- the subject inside the centre 80% of the square, so the phone's round or squircle crop (the maskable safe area) never cuts it;
- a full-bleed background in the look's accent or paper colour (give the hex), edge to edge, no frame;
- no letters, words, numbers, borders, shadows, gradients or photo-realism.

**Make it**: `npm run -s agent -- icon "$SCRATCH/icon-prompt.txt" --out "$SCRATCH/icon"`. It asks the image model of `IMAGE_PROVIDER` (`gemini` or `openai`; unset = whichever key is present, Gemini first; `GEMINI_IMAGE_MODEL`, default `gemini-3.1-flash-lite-image`, or `OPENAI_IMAGE_MODEL`, default `gpt-image-2.6-flare`), cuts the picture square, makes the 512, 192 and 180 px PNGs, stores them in the trip as a candidate with the provider/model used and the prompt, and prints the candidate's id. Look at `$SCRATCH/icon/icon-192.png`: if the subject is cut off, has letters or is lost at that size, change the prompt and make the second (the last this run); otherwise use it.

**Propose** it in the look's change set (or its own, when the look is not changing): `decider: owner` and `icon: <id>`; one sentence in the body on what it shows. Never with `options`. Only the owner's "Use this icon and approve" on the card makes it the trip's icon; an approved icon is already set, so triage only archives the closed proposal. The owner may instead upload their own image on the Look page.
