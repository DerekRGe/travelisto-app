/**
 * The drawings a theme can pick from (src/shared/theme.ts): a hero line drawing and the small mark that stands for
 * the trip (the app logo, the home-screen icon, the sign-in pages). They are data, so the same shapes draw in React
 * (components/Motif.tsx) and as SVG text in the Worker (icons, the portal's trip cards). Ids are neutral.
 *
 * Beside these built-in drawings, a look may carry its own (`hero: "own"`, `theme.art.hero`; roadmap 5.17, decided 2026-12-07): the
 * same shape of data, drawn for one trip by the assistant and checked by src/shared/theme-art.ts (path data and bounded numbers only, no
 * transforms). Everything here draws both the same way: `heroArtOf` and `markNodes` pick the art, the renderers write the markup.
 *
 * Adding a built-in drawing: add its id to HERO_IDS in theme.ts, its entry here, and a test snapshot of it in theme.test.ts.
 */
import type { HeroId } from "./theme";
import { fmt, HERO_STROKE, type OwnHero } from "./theme-art";

/** One shape in a 64×64 mark. `glyph` is the colour drawn on the tile, `tile` the tile's own colour. */
export interface MarkNode {
  /** An SVG path, or a circle as [cx, cy, r]. */
  d?: string;
  circle?: [number, number, number];
  paint: "glyph-fill" | "glyph-stroke" | "tile-stroke";
  /** Stroke width in the node's own units. */
  w?: number;
  transform?: string;
}

export interface HeroArt {
  /** Line drawing in a 160×72 box: stroked paths, then filled dots (with an optional transform). */
  strokes: string[];
  image?: string;
  dots: [number, number, number][];
  dotsTransform?: string;
  /** The same idea at logo size, used when a theme has no seal letters. */
  mark: MarkNode[];
}

/** Five stars in a 64×64 box. */
const STARS: [number, number, number][] = [
  [17, 9, 2.4],
  [18, 27, 2.7],
  [10, 17, 2.2],
  [25, 15, 1.9],
  [22, 21, 1.3],
];

export const HERO_ART: Record<Exclude<HeroId, "none" | "own">, HeroArt> = {
  // A ridge with one high peak, snowlines, a lake line below and a cluster of stars above.
  ridge: {
    strokes: [
      "M4 62 22 44l8 6 14-20 8 8 14-24 10 14 8-6 14 18 10-6 16 18 10-6 22 16",
      "M60 24l4-3 3 4 4-4M40 36l4-2 3 3M80 28l4-2 4 4",
      "M18 68h52M84 68h60",
    ],
    dots: STARS,
    dotsTransform: "translate(110 -2) scale(0.7)",
    mark: [
      ...STARS.map(([cx, cy, r]): MarkNode => ({ circle: [cx * 0.6 + 6, cy * 0.6 + 5, r * 0.6], paint: "glyph-fill" })),
      { d: "M6 54 20 36l5 5 12-21 7 10 4-4 11 28Z", paint: "glyph-fill" },
      { d: "M34 26l2.5 2 2-3 2.5 2.5", paint: "tile-stroke", w: 2 },
    ],
  },
  // Scalloped clouds, drawn as one flowing line.
  cloud: {
    strokes: [
      "M8 60h104a16 16 0 0 0 0-32 13 13 0 0 0-24-9 19 19 0 0 0-35 6 12 12 0 0 0-15 16 9 9 0 0 0-17 12",
      "M82 28a7 7 0 1 1 9 7",
      "M53 29a6 6 0 1 1 7 6",
      "M118 60h26a10 10 0 0 0 0-20 8 8 0 0 0-12 1",
      "M137 41a4.5 4.5 0 1 1 5 4",
      "M28 48a5 5 0 1 1 6 5",
    ],
    dots: [],
    mark: [
      { d: "M8 60h104a16 16 0 0 0 0-32 13 13 0 0 0-24-9 19 19 0 0 0-35 6 12 12 0 0 0-15 16 9 9 0 0 0-17 12", paint: "glyph-stroke", w: 6, transform: "translate(8 16) scale(0.36)" },
      { d: "M82 28a7 7 0 1 1 9 7", paint: "glyph-stroke", w: 6, transform: "translate(8 16) scale(0.36)" },
    ],
  },
};

/** What the mark shows when a theme has neither seal letters nor a hero: a ring and a dot. */
const GENERIC_MARK: MarkNode[] = [
  { circle: [32, 32, 15], paint: "glyph-stroke", w: 4 },
  { circle: [32, 32, 4.5], paint: "glyph-fill" },
];

/** A look's drawing: a built-in one by id, the look's own (`own`, checked art), or null for none. */
export function heroArtOf(hero: HeroId | undefined, own?: OwnHero): HeroArt | null {
  if (!hero || hero === "none") return null;
  if (hero === "own") return own ? { strokes: own.strokes, dots: own.dots ?? [], mark: own.mark, ...(own.image ? { image: own.image } : {}) } : null;
  return HERO_ART[hero];
}

/** The nodes of a theme's mark (seal letters are drawn as text, so they are not nodes). */
export function markNodes(hero: HeroId | undefined, own?: Pick<OwnHero, "mark">): MarkNode[] {
  if (hero === "own") return own?.mark.length ? own.mark : GENERIC_MARK;
  return hero && hero !== "none" ? HERO_ART[hero].mark : GENERIC_MARK;
}

/** Font size that fits 2 or 3 capital letters in the 64×64 tile. */
export const sealFontSize = (letters: string) => (letters.length >= 3 ? 21 : 27);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function nodeSvg(n: MarkNode, glyph: string, tile: string): string {
  const t = n.transform ? ` transform="${n.transform}"` : "";
  const shape = n.circle ? `<circle cx="${fmt(n.circle[0])}" cy="${fmt(n.circle[1])}" r="${fmt(n.circle[2])}"` : `<path d="${n.d}"`;
  if (n.paint === "glyph-fill") return `${shape} fill="${glyph}"${t}/>`;
  const stroke = n.paint === "glyph-stroke" ? glyph : tile;
  return `${shape} fill="none" stroke="${stroke}" stroke-width="${fmt(n.w ?? 2)}" stroke-linecap="round" stroke-linejoin="round"${t}/>`;
}

/** What a logo shows: seal letters, or the mark of a built-in drawing (`hero`) or of the look's own (`hero: "own"` and `own`). */
interface MarkOpts {
  seal?: string;
  hero?: HeroId;
  /** The look's own drawing (checked art), used when `hero` is `own`. */
  own?: Pick<OwnHero, "mark">;
  glyph: string;
  tile: string;
}

/**
 * The inside of a 64×64 logo: seal letters if the theme has them, else its hero's mark, else a ring. `glyph` and
 * `tile` are `#rrggbb` or `var(--…)`; the caller draws the tile itself.
 */
export function markInnerSvg(opts: MarkOpts): string {
  if (opts.seal) {
    return `<text x="32" y="${opts.seal.length >= 3 ? 39 : 41}" text-anchor="middle" font-family="ui-sans-serif,system-ui,-apple-system,sans-serif" font-size="${sealFontSize(opts.seal)}" font-weight="700" fill="${opts.glyph}">${esc(opts.seal)}</text>`;
  }
  return markNodes(opts.hero, opts.own)
    .map((n) => nodeSvg(n, opts.glyph, opts.tile))
    .join("");
}

/**
 * A hero drawing as standalone SVG text in one `colour` (`#rrggbb`), the same shapes and stroke components/Motif.tsx `HeroArt` draws.
 * `width`: pixel width (the height follows the 160×72 box). Used by the look preview command (scripts/look-preview.ts).
 */
export function heroSvg(art: HeroArt, colour: string, width = 160): string {
  const strokes = art.strokes.map((d) => `<path d="${d}"/>`).join("");
  const dots = art.dots.map(([cx, cy, r]) => `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}"/>`).join("");
  const dotsGroup = dots ? `<g fill="${colour}"${art.dotsTransform ? ` transform="${art.dotsTransform}"` : ""}>${dots}</g>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${fmt((width * 72) / 160)}" viewBox="0 0 160 72" fill="none"><g stroke="${colour}" stroke-width="${HERO_STROKE}" stroke-linecap="round" stroke-linejoin="round">${strokes}</g>${dotsGroup}</svg>`;
}

/** A complete logo as SVG text: a rounded tile in `tile` with the mark in `glyph`. */
export function logoSvg(opts: MarkOpts & { className?: string; size?: number }): string {
  const size = opts.size ? ` width="${opts.size}" height="${opts.size}"` : "";
  const cls = opts.className ? ` class="${opts.className}"` : "";
  return `<svg${cls}${size} viewBox="0 0 64 64" aria-hidden="true"><rect x="2" y="2" width="60" height="60" rx="14" fill="${opts.tile}"/>${markInnerSvg(opts)}</svg>`;
}
