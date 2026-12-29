/**
 * The layout's widths as media queries for code (matchMedia, useMedia), the same as Tailwind's `sm:` and `lg:` (roadmap D.18a).
 *
 * In rem, as Tailwind writes its own: a media query's rem is the browser's default font size, so with a larger default text size
 * (a browser setting) the laptop layout starts at a wider window, and code that asks in px would disagree with the stylesheet
 * (a sidebar drawn by CSS while the code thinks it is a phone). At the normal 16px they are 640px and 1024px, as before.
 * `scripts/no-px-breakpoints.test.ts` fails on a width in px in a media query.
 */

/** From a large phone or small tablet up: Tailwind's `sm:` (640px at the normal text size). */
export const SM_UP = "(min-width: 40rem)";
/** Narrower than `sm:`: a phone. The exact inverse of SM_UP, with no gap between them. */
export const PHONE = "not all and (min-width: 40rem)";
/** The laptop layout (the sidebar, no tab bar): Tailwind's `lg:` (1024px at the normal text size). */
export const LG_UP = "(min-width: 64rem)";
