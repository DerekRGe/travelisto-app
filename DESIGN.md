---
name: Trip engine and Travelisto
description: One interface for many trips. The layout and parts are fixed; each trip brings its own colours, fonts, backdrop, drawing and seal as data.
colors:
  # Role names, not a trip's colours. The values are the neutral default the stylesheet ships with
  # (NEUTRAL_THEME, app/src/shared/theme-presets.ts). The Worker replaces every one of them per trip.
  paper: "#f5f6f7"
  surface: "#ffffff"
  ink: "#14181c"
  muted: "#566069"
  line: "#dde1e5"
  accent: "#2a5db0"
  positive: "#2e6a3b"
  highlight: "#8a5a00"
typography:
  display:
    fontFamily: "var(--font-heading)"
    fontSize: "2.5rem"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "var(--font-heading)"
    fontSize: "1.75rem"
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "var(--font-heading)"
    fontSize: "1.0625rem"
    fontWeight: 500
  body:
    fontFamily: "var(--font-body)"
    fontSize: "0.9375rem"
    fontWeight: 400
  label:
    fontFamily: "var(--font-body)"
    fontSize: "0.8125rem"
    fontWeight: 500
rounded:
  xs: "2px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  control: "10px"
  xl: "12px"
  2xl: "16px"
  full: "999px"
spacing:
  page-x-phone: "16px"
  page-x-tablet: "24px"
  page-x-desktop: "40px"
  sidebar: "16.25rem"
  tabbar: "min(4rem, 72px)"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.surface}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  button-ghost:
    textColor: "{colors.muted}"
    rounded: "{rounded.control}"
    padding: "0 16px"
    height: "40px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.2xl}"
  field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
    height: "44px"
  chip:
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    padding: "0 12px"
    height: "36px"
  tile:
    rounded: "{rounded.xl}"
    size: "40px"
---

# Design System: Trip engine and Travelisto

_Written by `/impeccable document` on 2026-12-05 from what is built, brought up to date with roadmap phase D on 2026-12-06 and with trip documents (the reader frame, roadmap F.8) on 2026-12-08 (`app/src/index.css`, `app/src/shared/theme.ts`, `app/src/shared/theme-presets.ts`, `app/src/portal/portal.css` and the components). It describes the engine, which serves every trip. It never describes one trip's look. Who the app is for is in `PRODUCT.md`. When this file and the code disagree, the code is what ships: fix this file, or open a task._

## Keeping to this file

- **Colours and fonts are each trip's** (its look, as data). Everything else here holds in every trip: the roles, sizes, shapes, shadows, parts and rules.
- **Every rule below says what enforces it** in an "Enforced by:" line, or in a bracket at the end of a Do or a Don't: a test or check by its path, or "review only".
- **A check that fails says how to fix it.** Read its message; a value that truly has to stay goes in the check's short ALLOW list with a reason, and a stale entry fails too.
- **A judgement rule is for the reviewer** (a pull request's review, and an Impeccable critique, `/impeccable critique`, where the contributor has it). "Don't drift toward a booking site" cannot be a test.
- **The accessibility scan** is `app/e2e` (axe scan on the core journeys, O.16e); it catches what a drawn page gets wrong that source checks cannot (contrast as drawn, names, roles).
- **Changing the interface:** `CONTRIBUTING.md` -> "Changing the interface".

## Overview

**Creative North Star: "The Trip Folder"**

The app is the folder someone keeps for a trip: tickets, a sheet for each day, notes in the margin, a stamped seal on the front. The page is paper. Cards are the documents in the folder. The seal, the backdrop lines and the heading font are what make one trip's folder plainly its own. Every screen should read as one of those documents, whatever colours a trip brings (decided 2026-12-05).

The layout and the parts never change between trips. A trip's look is data: two palettes of eight colour roles, a heading font, a body font, a backdrop pattern, a hero drawing and an optional seal. The backdrop and the drawing (with its emblem) come from the built-in ones or are drawn for the trip by the assistant, as checked line shapes in the look (roadmap 5.17). The engine derives every other colour from those roles and refuses a look whose text would be hard to read. So design work here is about layout, hierarchy, parts and states. It is never about a palette.

Travelisto, the portal, is the shelf the folders sit on. It wears its own look (`PORTAL_THEME`): ink on warm paper with no colour of its own, so the only colour on the trips page is each trip's.

The app must not drift toward a booking site (dense deal cards, badges, urgency, upsell), a work dashboard (rows of metric tiles, grey admin tables as the main experience) or a generic AI-made app (gradient headings, glassy cards, glows, a grid of identical cards for every section) (decided 2026-12-05).

**Key Characteristics:**

- Paper, then documents on it. One page colour, cards above it, sheets above those.
- One colour says "act here". Two support colours say "decided" and "shortlisted". Everything else is ink.
- Headings in the trip's heading font, sentence case, with no small label above them.
- The same parts at phone and laptop width; neither is the lesser version (`PRODUCT.md`).
- Plain words. A page that needs explaining is wrong.

## Colors

Colour is roles, not hues. A trip stores eight roles for light and eight for dark; dark is stored, not derived, because a dark palette is its own design. The values in this file's frontmatter are the neutral default and belong to no trip.

### Primary

- **Accent** (`--accent`, with `--accent-text` for words and `--accent-fill` under `--on-accent`): the one colour that says "act here". The active tab, primary buttons, route lines, the countdown. Rare by design.

### Secondary

- **Positive** (`--positive`, `--positive-soft`, `--positive-fill`): "decided, booked, fine".

### Tertiary

- **Highlight** (`--highlight`, `--highlight-soft`, `--highlight-fill`): "shortlisted, highlighted, expected". Also the tonal button.

### Neutral

- **Paper** (`--paper`): the page.
- **Surface** (`--card`, with `--card-edge`): cards and panels, above the paper.
- **Sunken** (`--sunken`, derived): wells and hovered ghost buttons, below the paper.
- **Ink** (`--ink`, `--ink-2`, `--ink-3`): text, secondary text, muted text. `--ink-3` is the stored `muted` role.
- **Placeholder** (`--placeholder`, derived): placeholder text in a field. The muted role, nudged until it reads at 4.5:1 on paper, card and sunken; in every look so far it equals `--ink-3`.
- **Line** (`--line`, `--line-strong`, `--control-edge`): hairlines, stronger dividers, the edge of inputs (3:1 or more on the page).

### Derived and fixed colours

- **Derived from the eight** by `resolveRoles()` in `app/src/shared/theme.ts`: the soft fills, the text-safe accent, borders, the hover fill, `--on-accent`, the two shadows and the money chart's three steps (`--fin-booked`, `--fin-quoted`, `--fin-est`: one hue, booked darkest). A theme may pin any of them by hand (`overrides`).
- **Type tones** (`--tone-red`, `-gold`, `-clay`, `-plum`, `-blue`, `-teal`, `-sand`, `-ink`): muted colours for the leading icon tile that says what an item is. Never a state.
- **Fixed, the same in every trip:** map categories (`--cat-hotel`, `-food`, `-sight`, `-shop`, `-transport`, `-pickup`, `-place`, and `--me`), weather pills (`--wx-*`), the amber warning words (`--warn-text`), a soft warning tint (`--caution`, mixed into the card under ink words), rail legs' lines (`--rail`), the award badge's fill (`--award`, white words) and the two avatar fills that are not a role (`--person-4`, `--person-5`, white initials). They carry meaning, not a look, so a theme does not change them. Each has a dark value in `app/src/index.css` that reads on the dark card (3:1 or more for a line or a mark; a fill keeps its white words at 4.5:1), and each is named for what it means, never for its hue (roadmap D.15).

### Named Rules

**The Roles Rule.** Code names a role, never a hue. Use the token utilities (`bg-paper`, `bg-card`, `text-ink-2`, `border-line`, `text-accent`, `bg-positive-soft`). A variable named after a trip's colour fails `app/src/shared/theme.test.ts`; a hex value in a component fails `app/scripts/no-raw-style-values.test.ts`, whose short allow-list (the looks' own data, the engine's contrast arithmetic, a trip card's fallback) gives a reason for each file.

Enforced by: `app/src/shared/theme.test.ts` (no trip-named variable) and `app/scripts/no-raw-style-values.test.ts` (no hex in code, no tick box or radio with its own colour).

**The Readable Look Rule.** A look is refused, on write and on read, when any of the seventeen text-and-surface pairs in `READABLE` falls under its minimum (4.5:1 for text, 3:1 for input edges). New text colours go on a surface that is in that list, or the list grows.

Enforced by: `app/src/shared/theme.test.ts` (the `READABLE` pairs, on write and on read).

**The One Voice Rule.** Accent is for the thing to act on. State is positive or highlight. Type is a tone tile. Do not use accent to decorate.

Enforced by: review only (the money pages' part is `app/src/pages/money-pages.accent.test.ts`, the status part `app/scripts/one-status.test.ts`).

**The Stored Dark Rule.** Every part is checked in dark as well as light. Dark is not an inversion.

Enforced by: `app/src/shared/theme.test.ts` (both palettes' contrast), and the accessibility scan in `app/e2e` (axe scan on the core journeys, O.16e); a part drawn wrongly in dark is review only.

**The Problem Rule.** Something wrong (an invalid field, a failed save, "over target") is told by a mark, an edge and words, in ink, the same in every look and the portal: never by accent (it means "act here", and in the portal it is ink) and never by a colour of its own (the portal has none). An invalid field (`aria-invalid="true"`) gets an ink edge twice the hairline with a bar on its leading side; the words under it (`.problem`) are ink at weight 600, led by the warning triangle (`--problem-mark`), and linked to the field by `aria-describedby`. Several problems sit in a `.problem-box`: a card with a strong edge. The sign-in pages draw the same (roadmap D.5, 2026-12-05).

Enforced by: review only (`app/src/pages/money-pages.accent.test.ts` keeps accent off the money pages' problems).

## Typography

**Display Font:** the trip's heading font (`--font-heading`), one of the fonts in `FONTS` (`app/src/shared/theme.ts`): eighteen self-hosted variable fonts, serif, slab and sans, display and plain. It carries the trip's voice.
**Body Font:** the trip's body font (`--font-body`), from the same list. It carries dates, times, prices and long lists, so it is a plain, readable text face: a display face (Unbounded, Big Shoulders, Bodoni, Josefin) is a heading font only (review only). Each fixture trip shows a different pair (`fixtures/trips/*/theme.json`).
**Local-script font:** `--font-zh`, for a place's name in its own script beside the translated one.

**Character:** a serif heading over a plain sans in most looks, like a printed itinerary with typed notes. The fonts are self-hosted and a trip downloads only its own.

### Hierarchy

Seven sizes (`@theme` in `app/src/index.css`), and Tailwind's own steps between them for a few headings (`text-lg` 18, `text-xl` 20 for section and sheet titles, `text-2xl` and up for the portal's titles); no one-off font sizes. `app/scripts/no-raw-style-values.test.ts` fails on `text-[…]` with a length, or a `fontSize` written in code, outside its allow-list: SVG letters drawn on the seal's own grid, an avatar's initial sized to its circle, and "show the driver", sized to the screen.

- **Display** (500, `text-hero` 40px, line-height 1.1, tight tracking): the page title from 640px up, and the one big number or title on a page.
- **Headline** (500, `text-display` 28px, line-height 1.1): the page title on a phone, and panel titles.
- **Title** (500, `text-lead` 17px, heading font): card titles. Sheet titles use 20px and empty-state titles 18px in the heading font.
- **Body** (400, `text-copy` 15px): reading text. `text-sm` 14px for controls and interface text.
- **Label** (500 to 600, `text-meta` 13px): meta lines and chips. `text-xs` 12px for captions, counts and form labels (600, muted). Nothing is smaller, the map's credit line included (12px, not MapLibre's 10px).

**Text size:** every size is in rem, so text grows with the reader's browser or phone text setting (roadmap D.18); the px above are at the normal 16px. `app/scripts/no-px-font-sizes.test.ts` fails on a px font size in the stylesheets outside its allow-list: the number inside a map pin (a fixed drawing), and the phone tab bar's labels, which grow to 16px and stop so five fit on a 320px phone. Icons, the 40px icon tile and the phone header's round buttons stay their size; the words around them grow. Where large text no longer fits beside something, it moves under it (a container query in rem, or a flex basis): a day card's date goes above the day, a stop's picture above its name, a row's action under its words, the Settings list above the open place. A button wraps its words only when it is wider than what holds it. Nothing is cut short to fit; a summary clamped at the normal size is shown whole in a card narrow for its text size, and a list's one-line name (the Map's list) wraps. A label and its amount (money rows, Settle up, a bar's figure) share a line while both fit, and the amount moves under the label when they do not. A segmented switch wraps its options onto a second row rather than run off the screen; its side padding stops growing at 16px. A money page's opening sentence is the display size but no more than 15% of its card's width, so an amount fits its line on a phone with large text, and its figures go under their labels in a card under 16rem. Check a change at 200% in the local preview (Preview tools, Text size).

**Breakpoints in rem.** The layout's widths are Tailwind's, in rem (`sm:` 40rem, `lg:` 64rem: 640px and 1024px at the normal size), and so are a stylesheet's `@media` rules and the media queries code asks (`app/src/lib/breakpoints.ts`), so a browser set to a larger default text size gets the phone layout at a wider window everywhere at once (roadmap D.18a). `app/scripts/no-px-breakpoints.test.ts` fails on a px width in a media query. A box that holds side-by-side parts asks its own width (a container query in rem): Spend puts Settle up beside the chart only where both have room.

**Wrapping:** headings are balanced (`text-wrap: balance`); paragraphs, list items and captions wrap "pretty", so no paragraph ends on one word alone. A page's lede is held to a reading measure (`max-w-lg`, about 70 characters of the body font), as are the help page's paragraphs (roadmap D.15, T12).

### Named Rules

**The No Eyebrow Rule.** No small, spaced-out, upper-case label over a heading or a list, anywhere (decided 2026-12-05). The heading says it, in sentence case. A group that needs no heading gets none, and an `aria-label` where a screen reader needs a name. `app/scripts/no-eyebrows.test.ts` fails on the `eyebrow` class or prop, `uppercase` with `tracking-`, or `text-transform: uppercase`, and `app/e2e/routes.spec.ts` checks the drawn pages.

Enforced by: `app/scripts/no-eyebrows.test.ts`, and `app/e2e/routes.spec.ts` on the drawn pages.

**The Seven Sizes Rule.** Hierarchy comes from the scale, weight and the heading font. It never comes from capitals or letter-spacing.

Enforced by: `app/scripts/no-raw-style-values.test.ts` (no one-off font size), `app/scripts/no-px-font-sizes.test.ts` (rem, not px), `app/scripts/no-eyebrows.test.ts` (no capitals or letter-spacing as hierarchy).

**The 16 Pixel Field Rule.** Text in an input is 1rem (16px at the normal size, more with larger text), so a phone does not zoom on focus.

Enforced by: review only (the one `.field` rule in `app/src/index.css` sets it; a field with its own size is caught by `app/scripts/no-raw-style-values.test.ts` only when it writes a font size).

## Layout

- **Phone (under 1024px):** a sticky header with a blurred paper background (56px, taller when a trip's name in large text takes two lines; the sticky bars under it read its height from `--header-row`), the page, and a fixed tab bar 64px high plus the safe area (up to 72px with large text). A traveler has five tabs: Home first, Days second and More last in every phase, and only the two between them follow the trip (Explore and Prepare before it, Map and Spend on it, Journal and Spend after it). A follower has four that never move, and the Keepsake after them once the trip is over (`app/src/app/nav.test.ts`). Page padding is 16px, and 24px from 640px. A traveler's round Add button (44px) sits in the header between the brand and Search, on a bar the page scrolls under, so it is never over a row at rest or at the end of a page (roadmap Q.21; `app/e2e/add-button-clear.spec.ts`). A page leaves room at its end for the tab bar only. The one page without the header and the tab bar is a document being read (the reader frame, below).
- **Laptop (1024px and up):** a fixed sidebar 260px wide (16.25rem, so it grows with the text size and scrolls as a whole when it is taller than the screen), built by one function in a fixed order: Home and Days; the phase's two shortcuts; then the hubs as rows of their own (Trip, Explore and, after the trip, Past planning); and Help, Feedback and Settings in words at its foot. Before and on the trip, Documents joins Home and Days at the top (roadmap F.7). It has six to eight rows and shows all of them, foot included, at 1280 by 720 (roadmap D.17; `app/e2e/routes.spec.ts`); after the trip, when Past planning is added, Documents is on the Trip hub only, because eight rows and the foot did not fit (decided 2026-12-08, F.8). The page sits beside it at up to 64rem with 40px padding. Wide pages (the map, plan edit) go up to 112rem.
- **The portal:** a single centred column with its own header; no sidebar and no tab bar.
- **Sheets:** a dialog is a bottom sheet on a phone and a centred modal on a laptop, with a side-panel variant on laptop.
- **Touch:** on a coarse pointer, buttons are at least 44px high. Small buttons, chips, tick boxes and every text link drawn as a link (underlined, in a row or beside a title) keep their size but get an invisible 44px hit area (`.hit`), for every pointer, a mouse included: it is centred and never moves a neighbour, and where two meet the later one paints over the earlier. `app/src/components/ui/linkTouch.test.ts` fails on an underlined `<Link>` or `<a>` without `hit`. A mark on a map (a pin, a numbered place, a dot) is drawn small but the element that takes the tap is 44px square at every width, and no number on it is under 12px (`app/src/components/map/touch.ts`). A travel note between a day's stops is a 44px-tall button.
- **Lists:** Food, Hotels, Experiences and Shopping are one list (`TrackedCollection`), and Transport follows it: one column, a heading per city (or per day), the chosen first, the rest under "Other options (n)", and one "Show rejected (n)" at the end.
- **Rhythm:** Tailwind's 4px spacing scale. Cards pad 16 to 20px. A page header has 20px below it on a phone and 32px from 640px. (Enforced by: `app/scripts/no-arbitrary-spacing.test.ts` fails a plain px or rem length in a spacing utility, `px-[8px]`; which step a part uses is review only.)
- **Overflow:** the page never scrolls sideways, and nothing inside the page's main area is wider than it: `app/e2e/overflow.ts` reads every element, since the shell clips the document's own overflow (roadmap D.4). A row that must scroll does so inside `.scroll-x`, with an edge fade where there is more.
- **Long forms:** a form longer than a screen (the trip profile, the Look editor) is in named parts, with one Save in a bar that stays in view at the bottom (roadmap D.13).
- **Long pages:** the help page opens with a list of its sections to jump to; the trip profile is in named parts. A page is long because it holds a lot, not because its parts are spread out.
- **Motion:** 150, 200 and 300ms on an ease-out curve. A page fades in and rises 6px in 200ms. Every animation has a reduced-motion rule: the global one cuts CSS motion to 1ms, and where a change carries meaning (a sheet opening or closing, the seal, a pin dropping, the month changing, the discard question) the element gives itself a 150ms fade that does not move, by setting `--rm-dur`.
- **Motion that is there for joy (switch `clear-pages`):** rare, short and once. Three moments have it: the Went stamp landing on a stop's picture (260ms, only on the tap that marked it), the postmark on a wrapped-up day (its line draws for 700ms, the stamp comes down at 500ms; `DayPostmark`), and the stops gliding between reading and Edit day (200ms in, 140ms out; `use-settle.ts`). It moves `transform` and `opacity` only (and the postmark's line), never delays a tap, and shows a finished picture with a 120 to 150ms fade under reduced motion. Never: confetti, a list whose rows arrive one by one, or motion on the tab bar, search, money figures, form fields, errors, anything late, or map labels. A pulse that marks a place beats three times and rests.

## Elevation & Depth

Three levels, as built: paper; cards with a hairline edge (`--card-edge`) and a faint shadow (`--shadow`); and sheets, menus and toasts with a stronger one (`--shadow-lg`). Shadows are tinted from the look's ink in light and are plain black in dark. The sticky header and the tab bar are translucent paper with a blur, not a shadow.

**Direction (decided 2026-12-05): more lift.** Cards should feel more like physical documents on a desk. Tried in roadmap D.15 inside the document shadow only (`resolveRoles()` in `app/src/shared/theme.ts`): a firmer contact shadow under the edge and a longer, softer one that falls below the card, as paper lifts off a desk. Before and after are in the evidence note D.15/lift/ (maintainer's private repository) for the maintainer to compare; it holds in every look because the shadow is tinted from the look's own ink, and in dark it is plain black.

### Shadow Vocabulary

- **Document** (`--shadow`: `0 1px 3px` and `0 12px 28px -12px`, at 9% and 24% in light, 50% and 70% in dark): cards and the selected segment of a switch. Until D.15 it was `0 1px 2px` and `0 4px 16px -6px` at 5% and 12%.
- **Floating** (`--shadow-lg`: `0 2px 6px` and `0 18px 48px -12px`, at 6% and 26% in light): sheets, menus, popovers.

### Named Rules

**The Two Shadows Rule.** There are two shadows and both are theme variables. Do not write a third by hand.

Enforced by: `app/scripts/no-hand-shadows-radii.test.ts` (a blurred `box-shadow` that is not `--shadow` or `--shadow-lg`, `shadow-[…]` and stock `shadow-md`; a ring with no blur is an edge and passes).

## Shapes

Soft, never round-everything. Cards 16px; sheets 20px (1.25rem). Icon tiles 12px. Buttons and fields 10px (small buttons 8px). Seals and tick boxes 6px. Chips, switches and avatars fully round. Borders are 1px hairlines in a line role. The seal is two or three capital letters on a tile, set slightly askew like a stamp; it is the trip's mark in the header, on the portal's cards and as the home-screen icon.

Enforced by: `app/scripts/no-hand-shadows-radii.test.ts` (an arbitrary radius in code, and a stylesheet radius off the 6, 8, 10, 12, 16px and fully round scale; each exception is in its ALLOW list with a reason). Which part gets which corner is review only.

## Components

### Buttons

- **Shape:** gently rounded (10px), 40px high, 44px on touch; 14px text at weight 550. Pressing scales to 0.97.
- **Primary** (`.btn-primary`): accent fill with `--on-accent` text. One per view where possible.
- **Secondary** (`.btn-secondary`): card background with a strong hairline.
- **Ghost** (`.btn-ghost`), the quiet button: no fill, ink words and a `--line-strong` edge (switch `clear-pages`, set on `<html>` by the Shell; without it, text only). A sunken background on hover. Never a grey fill at rest: it reads as switched off. An icon-only one (`iconOnly()`) has no edge.
- **Tonal** (`.btn-tonal`): highlight-soft, for a secondary action that still needs to stand out.
- **Small** (`.btn-sm`): 32px high, 13px text, with the 44px hit area.
- **A secondary action is bordered, never bare text** (2026-12-09): a way into a feature that sits beside the page's own content (the itinerary's "Unavailable hours (2)", a day's "Add unavailable hours" and "All unavailable hours") is a `.btn-secondary .btn-sm` with its icon, 44px tall on a day page (`min-h-11`) and the height of its neighbours in a page header's actions. A ghost button alone on a line reads as a sentence.
- **Suggest** (`SuggestChangeButton`): the change bubble and "Suggest" on a phone, "Suggest a change" from 640px; the whole phrase ("Suggest a change", or "Suggest a change to <city>") is always its accessible name and tooltip. The same short word in every language and on every page; only a different action that opens the same dialog ("Swap or change", "Suggest adding it") keeps its own words.
- **Disabled:** 50% opacity, the same for every control. Publish is disabled while there is nothing to publish (roadmap D.7).
- **Focus:** a 2px accent outline, 2px away, on every focusable element.
- **Words, not pictures:** a button shows its word at every width ("Filter", "Map", "Directions"). Only a short named set may be an icon alone, each with an accessible name and a tooltip saying the same (`ICON_ONLY` in `app/src/components/ui/iconOnly.ts`; `iconOnly.test.ts` fails on any other): close (×), previous and next (‹ ›), help (a ? that opens a short note: `HelpTip`), move (a drag handle, ↑ ↓), remove (× or a bin on a row being edited), clear (× in a search field), send (↑ after a comment), locate (a map's crosshair) pin (a place's mark on a map) (D.11), and, on a phone only, the itinerary header's suggest (a speech bubble) and unavailable hours (a clock with its count), which become words from 640px so the header's actions sit on one line; and the frame's two, which sit where no word fits and are the same on every page: search and account (a traveler's avatar, to Settings) in the phone header (D.15). The sidebar's Help, Feedback and Settings are rows with their words, and a follower's phone header says "Settings" (D.17).

### Chips

- **Style** (`.chip`): a 36px pill with a strong hairline and 13px text; a quieter count inside.
- **State:** `aria-pressed` marks the chosen filter.

### Cards / Containers

- **Corner Style:** 16px.
- **Background:** the surface role on paper.
- **Shadow Strategy:** the document shadow; see Elevation & Depth.
- **Border:** 1px `--card-edge`.
- **Icon tile** (`.tile`): a 40px square with 12px corners in a type tone, leading a list card to say what the item is.
- **Cards in a row are one height** (decided 2026-12-18). Cards side by side (a grid, or a wrapping row) are as tall as the tallest in their row, whatever their text: the card fills its cell (`h-full`, or `height: 100%` on a card inside a list item), never sized to its own content, and never laid out as separate column stacks (`CardGrid` is a real row grid). A box alone in a grid list's item fills it already (a base rule in `app/src/index.css`). Enforced by: `unevenCards` in `app/e2e/overflow.ts` (rows aligned at any edge, columns side by side, open dialogs and sheets; proved on planted pages in `app/e2e/routes.spec.ts`), run on every page of `app/e2e/routes.spec.ts`, on the portal and main pages in `app/e2e/a11y.spec.ts`, and on the Add sheet in `app/e2e/capture.spec.ts`.

### Status (`ItemState`)

- **One part in every list** (`app/src/components/ItemState.tsx`, roadmap D.8): a small mark before a short word, in a role colour, at 13px. Idea, Shortlist, Chosen (positive, a check), To do and To book (ink-2, a dashed ring), "Alex is booking" (ink-2), late (ink, the problem triangle, weight 600: never the accent), Done, Booked and Paid (positive, a filled check), "€790 to pay" (highlight: expected, not spent), Not going (ink-3). Never colour alone.
- **The large seal** (`StatusBadge`) is only the header of an item's own sheet or page. `app/scripts/one-status.test.ts` fails on a list that imports it.
- **What is left before the trip** is one row everywhere it appears (`BeforeTripList`): the kind tile and title, then the status, the one date to act on and what it is for, then who; and one action with one name: "Done", "I booked this", "Mark as paid". Below about 360px the action drops under the words. A task that names plan items is those items' booking rows, and Prepare's topic tile counts them the same way ("2 to book"), never as tasks "to do".

### Money (`Statement`)

- **A money page reads like a statement** (`app/src/components/finance/Dash.tsx`, roadmap D.9): one sentence that answers the page's question (are we within the target; what do I owe or am I owed), an optional plain line under it, then the figures as a table of label and amount. No rows of figure tiles. "Over target" and "you owe" are told by The Problem Rule, never in the accent (`money-pages.accent.test.ts`).
- **How firm a price is** is one hue, booked darkest (`--fin-*`), and an estimate also wears a hatch (`.fin-hatch`): the only repeating stripes in the app. The detector's "repeating stripes" advisory reads that one stylesheet rule on every page; it stays, because the hatch is the chart's meaning, not decoration.

### Inputs / Fields

- **Style** (`.field`): 44px high, 10px corners, a 1px `--control-edge` border, paper background, 16px text. The label (`.label`) sits above: 12px, weight 600, muted, sentence case.
- **Focus:** the border turns accent with a 2px accent outline.
- **Placeholder:** the placeholder role, never the browser's own grey (`::placeholder` in `app/src/index.css`).
- **Problem:** see The Problem Rule: an ink edge with a leading bar, and the words under the field with the warning triangle.
- **Switch** (`.switch`): 48 by 28px; ink when on, so it never reads as a state colour.
- **Tick boxes and radios:** drawn by the app, never the browser's own (2026-12-06): a 20px box (a circle for a radio) with the control edge, 6px corners; chosen is filled ink with a paper tick or dot. Ink, never the browser's blue (roadmap D.14); a control that sets its own `accent-…` colour fails `app/scripts/no-raw-style-values.test.ts`.
- **Dropdowns** (`select.field`): the app draws the arrow, a 16px grey chevron 12px clear of the edge; a select with its own icon takes `bg-none`.
- **Charts in the portal** (Admin, Usage): one measure a day as ink columns over 30 days, 2px apart, on a hairline baseline with the peak labelled once; pointing at a day names it and its figure above the columns, and the same figures are a table for a screen reader. A share of a limit is an 8px ink bar on a sunken track.
- **Choice** (`.choice`): a radio or checkbox in a card, pressed anywhere. Chosen is a sunken card with a doubled ink edge and a 600 label; keyboard focus is a 3px ink outline clear of the card. The two never look alike.
- **Kind of stop** (`KindPicker`): radios as tiles, at least 72px wide and 64px high, each with the icon the stop will show over its word; chosen as in Choice. For a stop someone typed in, in every form that adds or changes one. An activity's icon is a Ferris wheel, which says no one sport; Other is a map pin.

### Settings

- **A list of places, then one place** (roadmap D.16, `app/src/pages/SettingsPage.tsx`): Settings opens as who is signed in and at most four rows. A row is 56px with an icon, the place's name and, under it, the choice in force in one line ("English · Dark"); never a paragraph. On a phone a place is a page of its own under Settings. From 1024px the list stays on the left (224px, 256px from 1280px) with the open place beside it, no wider than 576px: the width goes to the list, never to stretching a control.
- **A group is named for whose choice it is** (`SettingsGroup`): "Your account", "This device", or the thing itself for what the whole trip shares, with one line saying so once. No badge on each row. A row is 56px; the line under a row's name, and a group's note, are 13px in the second ink, never the 12px caption size, because they are help someone needs.
- **A personal choice applies at once; a choice for everyone is applied in a step.** Appearance, prices, the language and a notification switch change as they are pressed. Group rules are picked first and written by "Apply changes", with Cancel beside it and the result said in the same row; the trip's languages keep their Save. No "are you sure?" over a harmless switch.
- **A place never disappears while it loads or when loading fails**: it says so in its own row, and a failure keeps "Try again" beside it.

### Navigation

- **Sidebar (laptop):** paper with a hairline on its right; rows 40px tall, each an icon and a word, in groups parted by a hairline and with no headings. A hub's row ends in a chevron. The row for the open page is in accent on the soft accent; a page listed on a hub lights the hub's row.
- **More (phone):** the last tab, a short index in one order: Bookings and what waits for an answer, the hubs, then Settings, Help, Feedback and All trips. It never unfolds a hub's pages.
- **Settings lights no tab.** It is opened from every page, and its Back returns to the page the person came from.
- **Tab bar (phone):** icons with labels on translucent paper; the active tab in accent.
- **Header (phone):** the seal, the page name and the way back. Back names a page the person can see at that width.
- **Hubs:** Trip (with Together inside it), Explore and, after the trip, Past planning are lists of their pages, each with a line saying what needs doing there or else what is there; never a grid of identical cards. After the trip no line says to book, decide or get ready.
- **Admin:** one heading scale on every page (`app/src/portal/AdminTitles.tsx`): the page title, a section heading at the trip app's section size, a card title at `text-lead` in the heading font.

### Reader frame (`ReaderFrame`)

The one part a trip document adds (roadmap F.5, documented in F.8; `app/src/components/documents/ReaderFrame.tsx`). A document at `/documents/<id>` is read inside the app, a PDF drawn a page at a time on a well:

- **Phone (under 1024px):** a page of its own with the whole screen. The shell leaves out its header and the tab bar on this address only (`app/src/app/Shell.tsx`), so a small phone keeps more than 400px for the page. A top bar holds Back (named by the page it returns to) and the title, up to two lines; a bottom bar, within reach of a thumb, holds where you are ("3 of 12"), the language switch (two-letter codes) and Share (or Download where a browser cannot share a file). The bottom bar is left out while it would hold nothing (opening, failed, not available).
- **Laptop (1024px and up):** inside the app frame beside the sidebar, which lights Documents. One bar: Back, the title in the heading font at 20px on one line (the full title on hover), "Page 3 of 12", the language switch, Download and Print.
- **The bars** wear the header's look: translucent paper with a blur and a hairline. No new colour, shadow or size.
- **The well** is `--sunken` and scrolls; each page is a sheet in the card colour with the document shadow, never recoloured in dark mode (the page is the author's). The well takes the route's focus, so Space and Page Down read on at once, and shows the 2px accent outline inside its edge for a keyboard.
- **Notices on the well** (a saved copy read offline, only in one language, a newer version, what its owner said changed, removed, the one-time "pinch or double-tap" hint on a touch screen) are paper with a hairline and an icon, 14px in the second ink, because a sunken notice would vanish on the sunken well.
- **Links inside the file** keep the file's own rectangle, at least 24px tall and centred on it, with a faint accent tint on press, hover and focus; a link out opens a new tab and says so to a screen reader. Not 44px: a contents page's lines are closer than that.
- **What is on screen never changes under the reader:** a newer version is offered, and a removed or not-shared document is one "not available" page, so a named document's existence is never told.

### Signature parts

- **Seal** (`.seal`): the trip's letters as a stamp.
- **Backdrop** (`.motif-backdrop`): the look's line pattern as a faint one-colour mask behind the home page, headers and empty states. The portal draws its own travel doodles and never a trip's backdrop.
- **Local word:** on a trip whose places have names in a local script, a page's title may carry one short word in that script (`localScript.pageWords`, `app/src/components/PageWord.tsx`), in the accent colour before the title and smaller than it. Decoration only: a screen reader skips it, and it never appears in the menus.
- **Hero drawing:** a line drawing from the look, faint, beside page titles and above empty states. A drawing made for one trip keeps the built-in style: a few confident strokes, round caps, no fills except small dots, one wide low scene in a 160×72 box; its emblem is the same idea, bold enough to read at 32 px. A backdrop made for one trip is quiet and even, with no focal point, and joins at its tile edges.
- **Empty state:** the hero drawing, a title in the heading font, one sentence and at most one action, in the viewer's own words: an owner, a traveler and a follower each get theirs (`RoleEmptyState`, roadmap D.12). Filters do not show over an empty list.
- **Home's backdrop band starts at the top of the page, behind any card above the heading** (a proposal that waits for me), never over it: each Home takes those cards as `top` and draws them inside the band. No drawing stands on the band in any phase: at the screen's right edge it was cut off and far from everything (decided 2026-12-30). Documents has no card on Home: it is in the navigation, and after the trip in the line under Home.
- **The route map is on Home in every phase:** 30 rem on a phone and 26.25 rem on a laptop while planning, 26.25 and 23.75 in the final week and after the trip, and the compact live one on a trip day. The final week's to-dos must still start on a phone's first screen (decided 2026-12-30).
- **A tip is a toast,** never a card at the top of a page: the top of Home is for what waits for an answer (decided 2026-12-30).
- **Home before the trip has one kind of card: something that waits for my answer** (roadmap R.10, the `quiet-home` switch). The to-dos ("Before we go", the first three, then "See all (n)" to Prepare) and "New in Explore" are lists on the page itself, with hairlines above, between and below (`.plain-list`) and their edges on the page's own edge. Ideas and Forward a booking are one strip of the same kind: two columns from 640 px, a list on a phone, an 18 px icon in the third ink and no tile. A tap on Forward a booking copies the address, which is written out on Bookings only.
- **Trip map on Home:** on a trip day Home opens with the whole trip's map, where each group is on the route (the family view's map, compact: 200 px on a phone, 320 px wider). The day's card and its four actions must still sit on a phone's first screen, above the tab bar (decided 2026-12-14).
- **Masthead on a trip day:** the backdrop band runs from the top of the page behind that map down to the day's title.
- **Others today:** another party's own stops (another group's, or a journey booked only for them) are a separate card under Rest of today, titled with their names; never in my Now card (decided 2026-12-14).
- **Weather:** one line of plain words for where we sleep that night ("Partly cloudy, 22° by day, 16° at night"), or before the forecast reaches the day, the usual weather ("Usually about 18° by day"). A day card's chip says "Usually" in words too, never a "~".
- **Where we sleep:** one answer for every page (`app/src/shared/nights.ts`, roadmap D.2), said in words on a day ("Where we sleep"), never as an unlabelled icon.
- **Plate:** a place's photo with its credit, which folds away when there is no photo.
- **The Next card's photo** (switch `clear-pages`): a small square beside the stop's name, 80 px on a phone, so the card's four actions stay on the first screen. Never a wide picture above the name, never a logo, and nothing in its place when the stop has no photo.
- **Assistant name:** what the assistant wrote is signed "Robotita", which opens a short sheet saying what it is. The sheet is drawn at the end of the page, so the name can sit inside a sentence.

### One thing at a time (switch `clear-pages`)

- **A page opens on its content.** What the page is for is `about` on `PageHeader` / `FeatureScaffold`, behind a "?" beside the title. `lede` is only for something the page has to say today ("2 need your answer", a day's summary).
- **A fact is said once on a page.** A date to act by already says the thing is still to book or do (`shortWords`, `src/lib/left-words.ts`); a date in the heading is not repeated on the card; who found a place is in its sheet.
- **Details open on a tap,** under words that say what is there. Several closed parts in a row are one card with hairlines (`Disclosure variant="inset"`), never a card each.
- **A day, before its first stop:** its title, date and summary, then one line each for where we sleep and the weather, and only what applies.
- **A long list shows the most pressing few,** then "See all (n)", which opens the rest in place.
- **On the trip, nothing nags.** Once the trip has started no row says how many days late it is or names a date that has gone (`lib/on-the-road.ts`): what was for before the trip is one closed group, and what is still ahead says "Not booked yet" and its day.
- **Good news keeps its colour.** A stop we went to stays as it was, with a "Went" stamp on its picture; only one we didn't go to fades.
- **A choice is worded as what happens** ("We went somewhere else", "Just skip it"), never as yes and no.
- **A newer message about the same thing takes the older one's place,** so there is one Undo for a stop.

## Do's and Don'ts

### Do:

- **Do** name colours by role and let the look supply the value. (`app/scripts/no-raw-style-values.test.ts`, `app/src/shared/theme.test.ts`)
- **Do** check every change at phone and laptop width, in light and dark, in two looks that differ (a serif look with a backdrop, and one without). (Review only: the pull request template asks for the screenshots; the axe scan in `app/e2e` covers the core journeys in both themes.)
- **Do** write headings in sentence case and let the heading say what a small label would have. (`app/scripts/no-eyebrows.test.ts` for the label; sentence case itself is review only.)
- **Do** keep text readable for relatives who are not comfortable with apps: body text at 15px, nothing under 12px. (`app/scripts/no-raw-style-values.test.ts` and `app/scripts/no-px-font-sizes.test.ts`)
- **Do** say what is saved, what is waiting to send and what failed, as three different things. (Review only.)
- **Do** use the one word per decision: react, approve, choose. (`app/scripts/no-vote-in-text.test.ts`, `app/src/i18n/one-word.test.ts`, `app/src/i18n/one-action.test.ts`)

### Don't:

- **Don't** write a trip's name, place, person, currency or language into a component, its text or its styles. It comes from trip data (`CLAUDE.md` rule 3). (`npm run trip-neutral`, with the real words in a git-ignored private file on the maintainer's machine.)
- **Don't** add eyebrow text: no small upper-case, letter-spaced label over a heading or a list. (`app/scripts/no-eyebrows.test.ts`)
- **Don't** write a hex value, a colour named after a hue, a third shadow or a font size outside the seven. (`app/scripts/no-raw-style-values.test.ts` for the hex and the size, `app/scripts/no-hand-shadows-radii.test.ts` for the shadow, `app/src/shared/theme.test.ts` for a hue-named variable)
- **Don't** write a currency into the engine: a trip's currencies are its data, set when it is made (`npm run trip-neutral` fails on a currency code in `app/src` or `app/worker`, roadmap D.3).
- **Don't** drift toward a booking site: deal cards, badges, urgency, star ratings, upsell. (Review only.)
- **Don't** drift toward a work dashboard: rows of metric tiles and grey tables as the main experience. (Review only.)
- **Don't** drift toward a generic AI-made app: gradient headings, glassy cards, glows, emoji as icons, identical card grids. (Review only; an Impeccable critique reads for it.)
- **Don't** put a trip's backdrop or colours on Travelisto's own pages, or Travelisto's doodles inside a trip. (Review only.)
- **Don't** say "vote" in interface text. (`app/scripts/no-vote-in-text.test.ts`)
