/**
 * A theme: how one trip looks. Data, never code. One build serves every trip; the Worker writes the trip's theme into
 * each page (worker/theme-delivery.ts) as CSS custom properties, the app name, the icons and the manifest.
 *
 * What a theme holds (docs/development/architecture.md §7):
 *  - two palettes of eight colour roles, one for light and one for dark. Dark mode is STORED, not derived from light:
 *    a dark palette is its own design (a lighter accent, a dark card), and storing it lets the contrast check below
 *    look at exactly what people will see.
 *  - every other colour the interface uses (the pale fills, the text-safe accent, borders, the logo colours) is
 *    DERIVED from those eight by `resolveRoles()`, so a new theme is eight colours per mode, not forty.
 *  - `overrides`: a theme may pin any derived colour by hand. The two first gallery looks do, to reproduce what the
 *    apps looked like before themes existed to the last hex digit; a trip's own theme normally has none.
 *  - a heading font and a body font, chosen from FONTS (self-hosted in the build; a trip downloads only its own),
 *  - a backdrop pattern and a hero drawing, chosen from small libraries, or the look's own (`"own"`): artwork drawn for one trip and
 *    held in the look itself as checked shapes (`art`, src/shared/theme-art.ts; roadmap 5.17),
 *  - an optional seal: two or three capital letters that stand for the trip (the logo and the home-screen icon).
 *
 * Every value is checked strictly, because it is written into a <style> block and into SVG: colours are `#rrggbb`,
 * fonts, patterns and drawings are ids from the lists below, the seal is A to Z, own artwork is bounded numbers and path data. A theme whose text would be hard to
 * read is refused (`THEME_CONTRAST`), on write and on read, so a trip can never be served an unreadable page.
 */
import { z } from "zod";
import { contrast, ensureContrast, isHex, mix, rgbTriplet } from "./color";
import { ArtSchema, backdropImage, backdropSize, OwnHeroSchema } from "./theme-art";

// The page's CSP forbids eval, and zod compiles object parsers with `new Function` unless told not to; it reads the mode as
// each object schema is created, and this module can load before src/shared/trip-settings.ts (which also sets it).
z.config({ jitless: true });

// ---------- the allow-lists ----------

/**
 * Fonts shipped in the build. `family` is the CSS name @fontsource registers; `generic` is what a browser falls back
 * to before the file arrives. Only the faces a trip names are ever downloaded (each @font-face has a unicode-range and
 * a browser fetches a file only when text needs it).
 */
export const FONTS = {
  bricolage: { label: "Bricolage Grotesque", family: "Bricolage Grotesque Variable", stack: '"Bricolage Grotesque Variable", system-ui, sans-serif', kind: "sans" },
  hanken: { label: "Hanken Grotesk", family: "Hanken Grotesk Variable", stack: '"Hanken Grotesk Variable", system-ui, sans-serif', kind: "sans" },
  inter: { label: "Inter", family: "Inter Variable", stack: '"Inter Variable", system-ui, sans-serif', kind: "sans" },
  fraunces: { label: "Fraunces (soft)", family: "Fraunces Variable", stack: '"Fraunces Variable", Georgia, serif', kind: "serif" },
  newsreader: { label: "Newsreader", family: "Newsreader Variable", stack: '"Newsreader Variable", Georgia, serif', kind: "serif" },
  lora: { label: "Lora", family: "Lora Variable", stack: '"Lora Variable", Georgia, serif', kind: "serif" },
  // Added 2026-12-18 so the fixture trips can each show a voice of their own (fixtures/trips/*/theme.json).
  alegreya: { label: "Alegreya", family: "Alegreya Variable", stack: '"Alegreya Variable", Georgia, serif', kind: "serif" },
  bodoni: { label: "Bodoni Moda", family: "Bodoni Moda Variable", stack: '"Bodoni Moda Variable", Didot, Georgia, serif', kind: "serif" },
  bitter: { label: "Bitter (slab)", family: "Bitter Variable", stack: '"Bitter Variable", Rockwell, Georgia, serif', kind: "serif" },
  unbounded: { label: "Unbounded", family: "Unbounded Variable", stack: '"Unbounded Variable", system-ui, sans-serif', kind: "sans" },
  josefin: { label: "Josefin Sans", family: "Josefin Sans Variable", stack: '"Josefin Sans Variable", system-ui, sans-serif', kind: "sans" },
  bigshoulders: { label: "Big Shoulders Display", family: "Big Shoulders Display Variable", stack: '"Big Shoulders Display Variable", "Arial Narrow", system-ui, sans-serif', kind: "sans" },
  figtree: { label: "Figtree", family: "Figtree Variable", stack: '"Figtree Variable", system-ui, sans-serif', kind: "sans" },
  instrument: { label: "Instrument Sans", family: "Instrument Sans Variable", stack: '"Instrument Sans Variable", system-ui, sans-serif', kind: "sans" },
  mplus: { label: "M PLUS 1 (with Japanese)", family: "M PLUS 1 Variable", stack: '"M PLUS 1 Variable", system-ui, sans-serif', kind: "sans" },
  publicsans: { label: "Public Sans", family: "Public Sans Variable", stack: '"Public Sans Variable", system-ui, sans-serif', kind: "sans" },
  nunitosans: { label: "Nunito Sans", family: "Nunito Sans Variable", stack: '"Nunito Sans Variable", system-ui, sans-serif', kind: "sans" },
  manrope: { label: "Manrope", family: "Manrope Variable", stack: '"Manrope Variable", system-ui, sans-serif', kind: "sans" },
} as const;
export type FontId = keyof typeof FONTS;
export const FONT_IDS = Object.keys(FONTS) as [FontId, ...FontId[]];

/** Repeating line patterns behind the Home map and empty states. `file` is a one-colour mask in public/motifs. */
export const BACKDROPS = {
  contours: { label: "Contour lines", file: "/motifs/contours.svg", size: "240px 160px" },
  lattice: { label: "Lattice", file: "/motifs/lattice.svg", size: "28px 28px" },
  none: { label: "None", file: null, size: "240px 160px" },
} as const;
export type BuiltInBackdropId = keyof typeof BACKDROPS;
/** The built-in backdrops, and `own`: the look's own tile (`art.backdrop`). */
export const BACKDROP_IDS = [...(Object.keys(BACKDROPS) as BuiltInBackdropId[]), "own"] as unknown as [BuiltInBackdropId | "own", ...(BuiltInBackdropId | "own")[]];
export type BackdropId = (typeof BACKDROP_IDS)[number];

/** Hero line drawings (src/shared/brand-art.ts holds the built-in art), and `own`: the look's own drawing and mark (`art.hero`). */
export const HERO_IDS = ["ridge", "cloud", "none", "own"] as const;
export type HeroId = (typeof HERO_IDS)[number];

// ---------- the schema ----------

const hexColour = z.string().refine(isHex, "a colour written #rrggbb");

/** The eight colour roles of one mode. */
export const PALETTE_KEYS = ["paper", "surface", "ink", "muted", "line", "accent", "positive", "highlight"] as const;
const PaletteSchema = z
  .object({
    /** The page. */
    paper: hexColour,
    /** Cards and panels, sitting above the paper. */
    surface: hexColour,
    /** Text. */
    ink: hexColour,
    /** Secondary text (captions, meta lines). */
    muted: hexColour,
    /** Hairlines and borders. */
    line: hexColour,
    /** The one colour that says "act here": active tab, primary buttons, route lines. Rare. */
    accent: hexColour,
    /** First support: "decided, booked, fine". */
    positive: hexColour,
    /** Second support: "shortlisted, highlighted, expected". */
    highlight: hexColour,
  })
  .strict();
export type Palette = z.infer<typeof PaletteSchema>;

/** Derived colours a theme may pin by hand (CSS custom property names without the leading `--`). */
export const OVERRIDE_KEYS = [
  "card-edge", "sunken", "ink-2", "line-strong", "control-edge", "pin-ring",
  "accent-strong", "accent-soft", "accent-text", "accent-fill", "accent-fill-hover",
  "positive", "positive-soft", "positive-fill", "highlight", "highlight-soft", "highlight-fill", "on-accent",
  "tone-red", "tone-gold", "tone-clay", "tone-plum", "tone-blue", "tone-teal", "tone-sand", "tone-ink",
  "fin-booked", "fin-quoted", "fin-est",
] as const;
const OverridesSchema = z.partialRecord(z.enum(OVERRIDE_KEYS), hexColour);

export const ThemeSchema = z
  .object({
    light: PaletteSchema,
    dark: PaletteSchema,
    overrides: z.object({ light: OverridesSchema.optional(), dark: OverridesSchema.optional() }).strict().optional(),
    headingFont: z.enum(FONT_IDS),
    bodyFont: z.enum(FONT_IDS),
    backdrop: z.enum(BACKDROP_IDS),
    hero: z.enum(HERO_IDS),
    /** Two or three capital letters for the logo and icon. */
    seal: z.string().regex(/^[A-Z]{2,3}$/, "two or three capital letters A to Z").optional(),
    /** The look's own artwork (roadmap 5.17), named by `backdrop: "own"` and `hero: "own"`. */
    art: ArtSchema.optional(),
  })
  .strict()
  .superRefine((t, ctx) => {
    // Own art and the choice that names it come together: a choice of "own" needs its art, and art nothing names is refused (the picker
    // drops it when a built-in one is chosen instead), so a stored look never carries shapes no page draws.
    if (t.backdrop === "own" && !t.art?.backdrop) ctx.addIssue({ code: "custom", path: ["art", "backdrop"], message: 'backdrop "own" needs art.backdrop' });
    if (t.hero === "own" && !t.art?.hero) ctx.addIssue({ code: "custom", path: ["art", "hero"], message: 'hero "own" needs art.hero' });
    if (t.art?.backdrop && t.backdrop !== "own") ctx.addIssue({ code: "custom", path: ["art", "backdrop"], message: 'art.backdrop is drawn only with backdrop "own"' });
    if (t.art?.hero && t.hero !== "own") ctx.addIssue({ code: "custom", path: ["art", "hero"], message: 'art.hero is drawn only with hero "own"' });
    if (t.art && !t.art.backdrop && !t.art.hero) ctx.addIssue({ code: "custom", path: ["art"], message: "art with nothing in it" });
    for (const problem of contrastProblems(t)) ctx.addIssue({ code: "custom", message: problem });
  });
export type Theme = z.infer<typeof ThemeSchema>;

// ---------- colours: what the interface reads ----------

const WHITE = "#ffffff";
const BLACK = "#000000";
export type Mode = "light" | "dark";

/** Type colours for leading icon tiles ("what an item is"). Muted and theme-independent unless a theme pins them. */
const TONES: Record<Mode, Record<string, string>> = {
  light: { "tone-red": "#5d7330", "tone-gold": "#93701f", "tone-clay": "#a5603a", "tone-plum": "#7a4f86", "tone-blue": "#2f5f8f", "tone-teal": "#2f7a80", "tone-sand": "#7c7660", "tone-ink": "#3a4a45" },
  dark: { "tone-red": "#a9c27a", "tone-gold": "#d4ad5e", "tone-clay": "#d99168", "tone-plum": "#b896c9", "tone-blue": "#82a9d6", "tone-teal": "#74bcc3", "tone-sand": "#b6ad92", "tone-ink": "#b3c1bc" },
};

/**
 * Every colour variable the interface reads, for one mode, from the eight stored colours. Derivation is plain
 * arithmetic (src/shared/color.ts) so it can be tested and so a trip can see why a colour came out as it did;
 * text colours are nudged until they read on every surface they sit on.
 */
function derive(p: Palette, mode: Mode): Record<string, string> {
  const dark = mode === "dark";
  const toward = dark ? WHITE : BLACK;
  const sunken = dark ? mix(p.paper, BLACK, 0.25) : mix(p.paper, p.ink, 0.055);
  const surfaces = [p.paper, p.surface, sunken];
  const soft = (c: string) => mix(c, p.paper, dark ? 0.78 : 0.85);
  // Text on an accent-coloured fill: white, or the darkest of the palette, whichever reads better.
  const darkest = mix(p.paper, BLACK, 0.92);
  const onAccent = contrast(WHITE, p.accent) >= contrast(darkest, p.accent) ? WHITE : darkest;
  const away = onAccent === WHITE ? BLACK : WHITE; // a fill moves away from the colour printed on it
  const fill = (c: string) => ensureContrast(c, [onAccent], 4.5, away);
  const accentFill = fill(p.accent);
  const accentHover = onAccent === WHITE ? mix(accentFill, BLACK, 0.22) : mix(accentFill, WHITE, 0.3);
  const positive = ensureContrast(p.positive, [...surfaces, soft(p.positive)], 4.5, toward);
  const highlight = ensureContrast(p.highlight, [...surfaces, soft(p.highlight)], 4.5, toward);
  const shadowRgb = dark ? "0 0 0" : rgbTriplet(mix(p.ink, BLACK, 0.3));
  const [a1, a2, a3, a4] = dark ? [0.5, 0.7, 0.4, 0.7] : [0.09, 0.24, 0.06, 0.26];
  return {
    paper: p.paper,
    card: p.surface,
    "card-edge": mix(p.line, p.ink, dark ? 0.08 : 0.07),
    sunken,
    ink: p.ink,
    "ink-2": mix(p.ink, p.muted, 0.5),
    "ink-3": p.muted,
    // Placeholder text in a field: the muted role, nudged until it reads (4.5:1) on every surface a field sits on. Most looks keep their muted colour.
    placeholder: ensureContrast(p.muted, surfaces, 4.5, toward),
    line: p.line,
    "line-strong": mix(p.line, p.ink, dark ? 0.1 : 0.12),
    "control-edge": ensureContrast(mix(p.muted, p.paper, 0.3), surfaces, 3, toward),
    "pin-ring": dark ? p.ink : p.surface,
    accent: p.accent,
    "accent-strong": accentHover,
    "accent-soft": soft(p.accent),
    "accent-text": ensureContrast(p.accent, [...surfaces, soft(p.accent)], 4.5, toward),
    "accent-fill": accentFill,
    "accent-fill-hover": accentHover,
    positive,
    "positive-soft": soft(p.positive),
    "positive-fill": fill(positive),
    highlight,
    "highlight-soft": soft(p.highlight),
    "highlight-fill": fill(highlight),
    "on-accent": onAccent,
    shadow: `0 1px 3px rgb(${shadowRgb} / ${a1}), 0 12px 28px -12px rgb(${shadowRgb} / ${a2})`,
    "shadow-lg": `0 2px 6px rgb(${shadowRgb} / ${a3}), 0 18px 48px -12px rgb(${shadowRgb} / ${a4})`,
    motif: dark ? "0.08" : "0.07",
    ...TONES[mode],
    "fin-booked": dark ? mix(positive, WHITE, 0.4) : mix(positive, BLACK, 0.2),
    "fin-quoted": mix(positive, p.paper, dark ? 0.3 : 0.25),
    "fin-est": mix(positive, p.paper, dark ? 0.75 : 0.7),
  };
}

/** The final colour variables for a mode: derived, then the theme's own pins. */
export function resolveRoles(theme: Theme, mode: Mode): Record<string, string> {
  return { ...derive(theme[mode], mode), ...(theme.overrides?.[mode] ?? {}) };
}

/** The pairs that have to read, with the least contrast each may have (WCAG 2.x AA: 4.5 for text). */
const READABLE: [text: string, on: string, min: number, what: string][] = [
  ["ink", "paper", 4.5, "text on the page"],
  ["ink", "card", 4.5, "text on cards"],
  ["ink", "sunken", 4.5, "text on sunken panels"],
  ["ink-2", "paper", 4.5, "secondary text on the page"],
  ["ink-3", "paper", 4.5, "muted text on the page"],
  ["ink-3", "card", 4.5, "muted text on cards"],
  ["accent-text", "paper", 4.5, "accent words on the page"],
  ["accent-text", "card", 4.5, "accent words on cards"],
  ["positive", "paper", 4.5, "first support colour as words on the page"],
  ["positive", "card", 4.5, "first support colour as words on cards"],
  ["highlight", "paper", 4.5, "second support colour as words on the page"],
  ["highlight", "card", 4.5, "second support colour as words on cards"],
  ["highlight", "highlight-soft", 4.5, "second support colour as words on its own soft tint (a pill)"],
  ["on-accent", "accent-fill", 4.5, "text on accent buttons"],
  ["on-accent", "accent-fill-hover", 4.5, "text on a hovered accent button"],
  ["on-accent", "positive-fill", 4.5, "text on the first support colour"],
  ["on-accent", "highlight-fill", 4.5, "text on the second support colour"],
  ["control-edge", "paper", 3, "the edge of inputs on the page"],
];

/** One pair that does not read: which mode, the two roles (`ink` on `paper`), what it is for, and the contrast it has against what it needs. */
export interface ContrastFailure {
  mode: Mode;
  text: string;
  on: string;
  what: string;
  ratio: number;
  min: number;
}

/** Every pair of a theme that is too hard to read, as structure (the theme picker words them in the person's language). */
export function contrastFailures(t: z.input<typeof ThemeSchema> | Theme): ContrastFailure[] {
  const out: ContrastFailure[] = [];
  for (const mode of ["light", "dark"] as const) {
    const palette = t[mode];
    if (!PALETTE_KEYS.every((k) => isHex(palette?.[k]))) continue; // the field errors say what is wrong
    try {
      const roles = resolveRoles(t as Theme, mode);
      for (const [text, on, min, what] of READABLE) {
        const ratio = contrast(roles[text], roles[on]);
        if (ratio < min) out.push({ mode, text, on, what, ratio, min });
      }
    } catch {
      // a pinned colour that is not a colour: the field error says so
    }
  }
  return out;
}

/** Plain-language reasons a theme would be hard to read; empty when it is fine. */
export function contrastProblems(t: z.input<typeof ThemeSchema> | Theme): string[] {
  return contrastFailures(t).map((f) => {
    const roles = resolveRoles(t as Theme, f.mode);
    return `${f.mode}: ${f.what} has contrast ${f.ratio.toFixed(2)}:1, needs ${f.min}:1 (${f.text} ${roles[f.text]} on ${f.on} ${roles[f.on]})`;
  });
}

/** Is this schema issue the contrast rule (a custom issue on the whole theme) rather than a value that is not allowed? */
export const isContrastIssue = (i: { code: string; path: readonly PropertyKey[] }) => i.code === "custom" && i.path.length === 0;

/**
 * The field errors of a refused theme, as `{ "light.accent": "invalid", "": "contrast" }` keyed by `prefix` plus the path: a value that is
 * not allowed names its field; the contrast rule and a key the theme does not have name the whole theme.
 */
export function themeFieldErrors(issues: readonly { code: string; path: readonly PropertyKey[] }[], prefix = "theme"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of issues) out[[prefix, ...i.path.map(String)].join(".")] ??= isContrastIssue(i) ? "contrast" : "invalid";
  return out;
}

/** Parse and check a theme (a `themes.theme` column, a trip's snapshot, a request body). Throws a readable error. */
export function parseTheme(input: unknown): Theme {
  const r = ThemeSchema.safeParse(input);
  if (!r.success) throw new Error(`Invalid theme: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

// ---------- CSS ----------

/** The backdrop's two custom properties: a built-in file, or the look's own tile as a `data:` address (src/shared/theme-art.ts). */
function backdropVars(t: Pick<Theme, "backdrop" | "art">): { "backdrop-image": string; "backdrop-size": string } {
  if (t.backdrop === "own") {
    const own = t.art?.backdrop;
    return own ? { "backdrop-image": backdropImage(own), "backdrop-size": backdropSize(own) } : { "backdrop-image": "none", "backdrop-size": BACKDROPS.none.size };
  }
  const b = BACKDROPS[t.backdrop];
  return { "backdrop-image": b.file ? `url("${b.file}")` : "none", "backdrop-size": b.size };
}

/** The custom properties that are the same in light and dark: fonts and the backdrop. */
function sharedVars(t: Theme): Record<string, string> {
  return {
    "font-heading": FONTS[t.headingFont].stack,
    "font-body": FONTS[t.bodyFont].stack,
    ...backdropVars(t),
  };
}

const decl = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `--${k}:${v}`).join(";");

/**
 * Every custom property a theme sets for one mode (names without the leading `--`). The ONE place a theme becomes variables:
 * the Worker writes them into each page (`themeCss`), and the theme picker's preview sets the same ones on a container, so what
 * it shows cannot drift from what a trip is served. `shared`: the fonts and the backdrop too (a page writes them once, in light).
 */
export function themeVars(theme: Theme, mode: Mode, shared: boolean): Record<string, string> {
  const vars = { ...resolveRoles(theme, mode), ...(shared ? sharedVars(theme) : {}) };
  if (theme.backdrop === "none") vars.motif = "0";
  return vars;
}

/**
 * The CSS the Worker writes into a page: light on `:root`, dark on `:root[data-theme="dark"]` (the app sets that
 * attribute from the viewer's choice; src/lib/theme.tsx). Every value came through the schema, so nothing here needs
 * escaping, and nothing here may ever take a string that did not.
 */
export function themeCss(theme: Theme): string {
  const light = themeVars(theme, "light", true);
  const dark = themeVars(theme, "dark", false);
  // `:root:root` (two classes of weight) so the theme wins over the built stylesheet whatever order they load in: the
  // stylesheet arrives with the lazily loaded app chunk, after this block.
  return `:root:root{color-scheme:light;${decl(light)}}:root[data-theme="dark"]{color-scheme:dark;${decl(dark)}}`;
}

/** The same colours for a page with no app around it (sign-in pages): dark follows the device. */
export function themeCssForStandalonePage(theme: Theme): string {
  const light = resolveRoles(theme, "light");
  return `:root{color-scheme:light;${decl(light)}}@media (prefers-color-scheme:dark){:root{color-scheme:dark;${decl(resolveRoles(theme, "dark"))}}}`;
}

/** `theme-color` for the browser's chrome: the page colour of each mode. */
export const themeColors = (t: Theme) => ({ light: t.light.paper, dark: t.dark.paper });

/** JSON with object keys in a fixed order, so the same theme always serialises the same however it was built. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

/** A short fingerprint of a theme, for cache-busting icon URLs (changes when the theme does, and only then). */
export function themeVersion(t: Theme): string {
  const s = canonical(t);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/**
 * What the app needs of the theme beyond the CSS: which drawing and seal letters to draw (with the drawing itself when it is the look's
 * own, `art`), and the browser-bar colour of each mode. The Worker puts exactly this in the page (worker/theme-delivery.ts); the whole
 * theme (with its pinned colours) never travels to the browser.
 */
export const PageThemeSchema = z
  .object({
    hero: z.enum(HERO_IDS),
    art: OwnHeroSchema.optional(),
    seal: z.string().regex(/^[A-Z]{2,3}$/).optional(),
    colors: z.object({ light: hexColour, dark: hexColour }),
    /**
     * Set when the trip has its own icon (roadmap 5.13): the `?v=` of its icon URLs (worker/theme-delivery.ts `iconVersion`), so the
     * app's logo shows the same picture as the browser tab and the home screen. Not part of a look: the Worker adds it to the page.
     */
    icon: z.string().regex(/^[A-Za-z0-9._-]{1,120}$/).optional(),
  })
  .strict();
export type PageTheme = z.infer<typeof PageThemeSchema>;

export const pageTheme = (t: Theme): PageTheme => ({
  hero: t.hero,
  ...(t.hero === "own" && t.art?.hero ? { art: t.art.hero } : {}),
  ...(t.seal ? { seal: t.seal } : {}),
  colors: themeColors(t),
});
