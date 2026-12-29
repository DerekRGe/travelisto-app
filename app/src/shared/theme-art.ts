/**
 * A trip's own artwork (roadmap 5.17, decided 2026-12-07): a backdrop pattern and a drawing with its small emblem, drawn for one trip
 * and carried inside its look (`theme.art`, src/shared/theme.ts) beside the built-in ones (src/shared/brand-art.ts, public/motifs).
 *
 * The art is checked shapes as data, with optional SHA-256 references to stored PNG alpha masks (look-image.ts).
 * Image references become internal URLs only; arbitrary addresses and markup are never accepted. For vector shapes:
 * nothing a look carries reaches any of them except NUMBERS (bounded, written with at most two decimals) and PATH DATA made only of SVG
 * path command letters, digits, spaces, commas, dots and minus signs (`PATH_CHARS`: no exponent `e`, no other letter, no quote, angle
 * bracket, ampersand, parenthesis, `#`, `%`, `:` or `/`). Everything else in the markup (element names, colours, stroke widths of the
 * built-in style) is written by the renderers below and in brand-art.ts, never taken from a look. Counts and lengths are capped
 * (`ART_LIMITS`) so a look stays small: it travels in every page's CSS and data block.
 *
 * The shapes:
 *  - `hero`: the line drawing in a 160×72 box (stroked paths and a few filled dots), and its `mark`, the same idea in the 64×64 logo tile
 *    (paths and circles painted in the glyph or the tile colour). The same shape as a built-in drawing (`HeroArt`), minus transforms.
 *  - `backdrop`: one seamless tile of `size` [w, h] px whose stroked paths repeat behind the page, drawn as a one-colour mask like the
 *    built-in files in public/motifs.
 */
import { z } from "zod";
import { LookImageId, lookImageUrl } from "./look-image";

// The page's CSP forbids eval, and zod compiles object parsers with `new Function` unless told not to; it reads the mode as each
// object schema is created. This module's schemas are created BEFORE src/shared/theme.ts (which imports it) reaches its own
// `z.config`, so the mode is set here too (the smoke test under the enforced policy fails on an eval otherwise).
z.config({ jitless: true });

/** The caps every look's art is checked against. The assistant reads them from GET /api/triage/themes (`art`). */
export const ART_LIMITS = {
  /** Paths in one drawing, one mark or one backdrop tile. */
  paths: 24,
  /** Characters in one path's data. */
  pathLength: 1500,
  /** Filled dots in the drawing. */
  dots: 24,
  /** Shapes in the 64×64 mark. */
  markNodes: 24,
  /** The whole `art` object as JSON, in characters. */
  json: 12_000,
  /** The backdrop tile's width and height, in CSS pixels. */
  tile: { min: 16, max: 320 },
  /** The backdrop's stroke width, in the tile's pixels. */
  backdropStroke: { min: 0.5, max: 3 },
  /** A mark shape's stroke width, in the 64×64 box. */
  markStroke: { min: 0.5, max: 8 },
} as const;

/** The only characters path data may hold: the SVG path commands, digits, space, comma, dot and minus. */
export const PATH_CHARS = /^[Mm][MmLlHhVvCcSsQqTtAaZz0-9 ,.-]*$/;

const path = z
  .string()
  .max(ART_LIMITS.pathLength, `at most ${ART_LIMITS.pathLength} characters`)
  .regex(PATH_CHARS, "path data only: starts with M or m, then SVG path commands, digits, spaces, commas, dots and minus signs (no exponents)");
const num = (min: number, max: number) => z.number().min(min).max(max);

/** A filled dot in the 160×72 drawing: [cx, cy, r]. */
const Dot = z.tuple([num(-20, 180), num(-20, 92), num(0.3, 8)]);

/** One shape of the 64×64 mark: a path or a circle [cx, cy, r], painted in the glyph colour (filled or stroked) or stroked in the tile colour. */
const paint = z.enum(["glyph-fill", "glyph-stroke", "tile-stroke"]);
const markWidth = num(ART_LIMITS.markStroke.min, ART_LIMITS.markStroke.max).optional();
export const OwnMarkNodeSchema = z.union([
  z.object({ d: path, paint, w: markWidth }).strict(),
  z.object({ circle: z.tuple([num(0, 64), num(0, 64), num(0.5, 30)]), paint, w: markWidth }).strict(),
]);
export const OwnMarkSchema = z.array(OwnMarkNodeSchema).min(1).max(ART_LIMITS.markNodes);
export type OwnMarkNode = z.infer<typeof OwnMarkNodeSchema>;

/** The look's own drawing (160×72) and its mark (64×64). */
export const OwnHeroSchema = z
  .object({
    strokes: z.array(path).max(ART_LIMITS.paths),
    image: LookImageId.optional(),
    dots: z.array(Dot).max(ART_LIMITS.dots).optional(),
    mark: OwnMarkSchema,
  })
  .strict().refine((a) => a.strokes.length > 0 || !!a.image, "a drawing needs paths or an image");
export type OwnHero = z.infer<typeof OwnHeroSchema>;

/** The look's own backdrop: one seamless tile. */
export const OwnBackdropSchema = z
  .object({
    size: z.tuple([z.int().min(ART_LIMITS.tile.min).max(ART_LIMITS.tile.max), z.int().min(ART_LIMITS.tile.min).max(ART_LIMITS.tile.max)]),
    paths: z.array(path).max(ART_LIMITS.paths),
    image: LookImageId.optional(),
    /** Stroke width in the tile's pixels (1 when left out, like the built-in contour lines). */
    width: num(ART_LIMITS.backdropStroke.min, ART_LIMITS.backdropStroke.max).optional(),
  })
  .strict().refine((a) => a.paths.length > 0 || !!a.image, "a backdrop needs paths or an image");
export type OwnBackdrop = z.infer<typeof OwnBackdropSchema>;

export const ArtSchema = z
  .object({ hero: OwnHeroSchema.optional(), backdrop: OwnBackdropSchema.optional() })
  .strict()
  .superRefine((art, ctx) => {
    const size = JSON.stringify(art).length;
    if (size > ART_LIMITS.json) ctx.addIssue({ code: "custom", message: `the artwork is ${size} characters as JSON; at most ${ART_LIMITS.json}` });
  });
export type ThemeArt = z.infer<typeof ArtSchema>;

// ---------- drawing it ----------

/** A checked number as SVG text: at most two decimals, never an exponent. */
export const fmt = (n: number) => String(+n.toFixed(2));

/** The built-in look of a backdrop line (public/motifs/contours.svg). */
const BACKDROP_STROKE = 1;

/** The backdrop tile as a standalone SVG: the look's paths stroked in black, a one-colour mask the stylesheet tints (`.motif-backdrop`). */
export function backdropTileSvg(b: OwnBackdrop): string {
  const [w, h] = b.size;
  const paths = b.paths.map((d) => `<path d="${d}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><g fill="none" stroke="#000" stroke-width="${fmt(b.width ?? BACKDROP_STROKE)}" stroke-linecap="round" stroke-linejoin="round">${paths}</g></svg>`;
}

/**
 * The backdrop as the stylesheet's `--backdrop-image` value: an internal image URL, or a vector tile as a `data:` address. The page's policy allows images from
 * `data:` (worker/headers.ts `img-src`), so a served page and the picker's preview of an unsaved look draw the same bytes with no
 * request and no per-trip file, and a page kept for offline starts carries its backdrop. Percent-encoded, so the value holds no quote,
 * bracket or parenthesis.
 */
export const backdropImage = (b: OwnBackdrop) => b.image ? `url("${lookImageUrl(b.image)}")` : `url("data:image/svg+xml,${encodeURIComponent(backdropTileSvg(b))}")`;
export const backdropSize = (b: OwnBackdrop) => `${b.size[0]}px ${b.size[1]}px`;

/** The stroke width of every hero drawing, built-in or own (components/Motif.tsx draws the same). */
export const HERO_STROKE = 2.2;

/** What the assistant is told about the format (GET /api/triage/themes), so the skill holds no numbers of its own. */
export const ART_FORMAT = {
  where: "theme.art; name it with backdrop: \"own\" (needs art.backdrop) and hero: \"own\" (needs art.hero). Art nothing names is refused.",
  pathData: "SVG path data only: starts with M or m; allowed characters are the path commands MmLlHhVvCcSsQqTtAaZz, digits, space, comma, dot and minus. No exponents, no transforms.",
  hero: {
    box: [160, 72],
    strokes: "paths stroked in one colour, round caps and joins, stroke width 2.2 (fixed)",
    dots: "optional filled dots [cx, cy, r], r 0.3 to 8",
    mark: "the emblem in a 64×64 tile (a rounded square from 2 to 62): shapes { d } or { circle: [cx, cy, r] }, each with paint glyph-fill | glyph-stroke | tile-stroke and an optional stroke width w",
  },
  backdrop: {
    size: "[width, height] of one repeating tile in CSS pixels; it must join seamlessly at its edges",
    paths: "paths stroked in one colour (shown at about 7% strength behind text)",
    width: "optional stroke width, 1 when left out",
  },
  images: "Optional image is a stored PNG mask id from POST /api/portal/look-images (a gallery creator); paths or strokes may be empty when it is present. Use the browser picker to preview image artwork. The mark remains path data.",
  limits: ART_LIMITS,
} as const;
