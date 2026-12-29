/**
 * Editing a theme (roadmap 4.2): the small set of controls the theme picker offers, as pure functions over the theme record, so the
 * picker's state, the tests and the Worker's checks all use the same arithmetic.
 *
 * A theme stores eight colours per mode (src/shared/theme.ts). A person adjusts SIX in light mode (the accent, the page, the
 * cards, the text and the two support colours); everything else follows:
 *   - the dark palette is derived from the light edit (a lighter accent, a near-black page tinted like the light one),
 *     so one choice makes both modes, and the contrast check looks at what people will see in each;
 *   - muted text and the hairline are derived from the text and page colours, and nudged until they read;
 *   - a look's hand-tuned derived colours ("overrides") that depend on a colour just changed are dropped, so the edit shows.
 * Nothing here talks to a server or a page; the result is always run through the schema (`parseTheme`) before it is saved.
 */
import { ensureContrast, mix } from "./color";
import { OVERRIDE_KEYS, type BackdropId, type FontId, type HeroId, type Palette, type Theme } from "./theme";
import type { ThemeArt } from "./theme-art";

/** The colour roles a person adjusts. */
export const EDIT_ROLES = ["accent", "paper", "surface", "ink", "positive", "highlight"] as const;
export type EditRole = (typeof EDIT_ROLES)[number];

const WHITE = "#ffffff";
const BLACK = "#000000";

/** Derived colours a changed role makes stale: pinned values for them are dropped, in both modes. The type colours (`tone-*`) never depend on a role. */
// The fills are one group: the colour printed on them follows the accent, and the support fills and the buttons must each read against it.
const FILLS = ["accent-strong", "accent-fill", "accent-fill-hover", "positive-fill", "highlight-fill", "on-accent"];
const EVERYTHING = OVERRIDE_KEYS.filter((k) => !k.startsWith("tone-"));
const PINS: Record<EditRole, readonly string[]> = {
  accent: ["accent-soft", "accent-text", ...FILLS],
  positive: ["positive", "positive-soft", "fin-booked", "fin-quoted", "fin-est", ...FILLS],
  highlight: ["highlight", "highlight-soft", ...FILLS],
  // The page, the cards and the text are what every other colour is derived against.
  paper: EVERYTHING,
  surface: EVERYTHING,
  ink: EVERYTHING,
};

function withoutPins(theme: Theme, role: EditRole): Theme["overrides"] {
  if (!theme.overrides) return undefined;
  const drop = new Set(PINS[role]);
  const strip = (o: Record<string, string> | undefined) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => !drop.has(k))) : undefined);
  const light = strip(theme.overrides.light);
  const dark = strip(theme.overrides.dark);
  const out = { ...(light && Object.keys(light).length ? { light } : {}), ...(dark && Object.keys(dark).length ? { dark } : {}) } as NonNullable<Theme["overrides"]>;
  return Object.keys(out).length ? out : undefined;
}

/** A light-mode colour as it should look on a dark page: lighter, and readable on that page and its cards. */
const lifted = (hex: string, dark: Palette) => ensureContrast(mix(hex, WHITE, 0.4), [dark.paper, dark.surface], 4.5, WHITE);

/** Muted text: between the text and the page, nudged until it reads on both the page and the cards. */
const mutedFor = (p: Palette) => ensureContrast(mix(p.ink, p.paper, 0.35), [p.paper, p.surface], 4.5, p.ink);

/**
 * `theme` with one light-mode colour changed (`#rrggbb`), and what follows from it recomputed (see the top of this file).
 * Returns a new theme; the argument is untouched.
 */
export function editColour(theme: Theme, role: EditRole, hex: string): Theme {
  const light: Palette = { ...theme.light, [role]: hex };
  const dark: Palette = { ...theme.dark };
  if (role === "accent" || role === "positive" || role === "highlight") dark[role] = lifted(hex, dark);
  if (role === "paper") {
    dark.paper = mix(hex, BLACK, 0.93);
    dark.surface = mix(dark.paper, WHITE, 0.06);
    light.line = mix(hex, light.ink, 0.12);
    dark.line = mix(dark.paper, WHITE, 0.1);
    for (const r of ["accent", "positive", "highlight"] as const) dark[r] = lifted(light[r], dark);
  }
  if (role === "ink") dark.ink = mix(hex, WHITE, 0.9);
  if (role === "paper" || role === "ink" || role === "surface") {
    light.muted = mutedFor(light);
    dark.muted = mutedFor(dark);
  }
  const overrides = withoutPins(theme, role);
  const { overrides: _old, ...rest } = theme;
  return { ...rest, light, dark, ...(overrides ? { overrides } : {}) };
}

export const setFont = (theme: Theme, which: "headingFont" | "bodyFont", id: FontId): Theme => ({ ...theme, [which]: id });
/** `theme` with one piece of its own art set, or taken out (the whole `art` goes when nothing is left in it). */
function withArt<K extends keyof ThemeArt>(theme: Theme, key: K, value: ThemeArt[K] | undefined): Theme {
  const { art: _old, ...rest } = theme;
  const others = Object.fromEntries(Object.entries(theme.art ?? {}).filter(([k]) => k !== key)) as ThemeArt;
  const art: ThemeArt = value ? { ...others, [key]: value } : others;
  return art.backdrop || art.hero ? { ...rest, art } : rest;
}

/**
 * The art a picker can offer as "made for this trip": what the look holds now, else what the look it started from held (`spare`), so
 * choosing a built-in one and then the trip's own again brings the art back before anything is saved.
 */
export const availableArt = (theme: Theme, spare?: ThemeArt): ThemeArt => ({
  ...((theme.art?.backdrop ?? spare?.backdrop) ? { backdrop: theme.art?.backdrop ?? spare?.backdrop } : {}),
  ...((theme.art?.hero ?? spare?.hero) ? { hero: theme.art?.hero ?? spare?.hero } : {}),
});

/**
 * `theme` with another backdrop. Choosing a built-in one drops the look's own tile (a stored look never carries art nothing draws);
 * choosing `own` takes the tile from the look or from `spare`, and changes nothing when there is none.
 */
export function setBackdrop(theme: Theme, id: BackdropId, spare?: ThemeArt): Theme {
  if (id !== "own") return { ...withArt(theme, "backdrop", undefined), backdrop: id };
  const own = availableArt(theme, spare).backdrop;
  return own ? { ...withArt(theme, "backdrop", own), backdrop: id } : theme;
}

/** `theme` with another drawing; the look's own drawing and mark follow the same rule as its backdrop (`setBackdrop`). */
export function setHero(theme: Theme, id: HeroId, spare?: ThemeArt): Theme {
  if (id !== "own") return { ...withArt(theme, "hero", undefined), hero: id };
  const own = availableArt(theme, spare).hero;
  return own ? { ...withArt(theme, "hero", own), hero: id } : theme;
}

/** What a person typed for the seal, made valid as far as it can be: capital letters A to Z, at most three. */
export const normalSeal = (typed: string): string => typed.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);

/** `theme` with the seal letters; fewer than two letters is no seal (the drawing's mark is used instead). */
export function setSeal(theme: Theme, typed: string): Theme {
  const letters = normalSeal(typed);
  const { seal: _old, ...rest } = theme;
  return letters.length >= 2 ? { ...rest, seal: letters } : rest;
}

// ---------- gallery names ----------

export const LOOK_NAME_MAX = 40;
export type LookNameProblem = "empty" | "too_long" | "characters";

/**
 * A gallery name is typed by a person and shown to everyone who makes a trip, so it is a short plain label: one to forty
 * characters, no angle brackets or control characters (nothing that could be read as markup), and nothing else about it is trusted.
 * Returns the cleaned name, or the reason it was refused.
 */
export function checkLookName(typed: unknown): { ok: true; name: string } | { ok: false; problem: LookNameProblem } {
  if (typeof typed !== "string") return { ok: false, problem: "empty" };
  const name = typed.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, problem: "empty" };
  if ([...name].length > LOOK_NAME_MAX) return { ok: false, problem: "too_long" };
  if (/[\p{Cc}\p{Cf}<>&"`\\]/u.test(name)) return { ok: false, problem: "characters" };
  return { ok: true, name };
}

/** A gallery key for a saved look: `look-` and 12 random hex digits. Never one a built-in or another person's entry holds. */
export function newLookKey(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return `look-${[...random(6)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
