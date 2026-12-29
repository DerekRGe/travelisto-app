/**
 * Test helper: a made-up look with its own backdrop and drawing (roadmap 5.17), for the made-up fixture place: a hill town by the sea
 * under a sun, with a backdrop of roof-tile scallops. The same look as docs/evidence/5.17/example-look.json.
 */
import type { Theme } from "../shared/theme";
import type { OwnBackdrop, OwnHero } from "../shared/theme-art";

/** The emblem's hill: a path only the look's own mark draws, to find it in a page or an SVG. */
export const OWN_MARK_HILL = "M8 50C16 44 22 35 32 33S50 39 56 50Z";

export const OWN_HERO: OwnHero = {
  strokes: [
    "M6 58C26 52 38 40 56 36S88 30 104 40 132 54 154 58",
    "M50 37.1V30l5-4 5 4v4.5M62 34.1V25l5-4 5 4v7.5M76 32.2V26l4-3 4 3v6.4",
    "M88 32.9V19a3 3 0 0 1 6 0v15.5",
    "M14 66c4-3 8-3 12 0s8 3 12 0 8-3 12 0M78 66c4-3 8-3 12 0s8 3 12 0 8-3 12 0 8-3 12 0",
    "M128 22a7 7 0 1 0 14 0a7 7 0 1 0-14 0",
  ],
  dots: [
    [116, 45, 1.6],
    [122, 48, 1.6],
    [128, 51, 1.6],
  ],
  mark: [
    { circle: [45, 19, 6], paint: "glyph-fill" },
    { d: OWN_MARK_HILL, paint: "glyph-fill" },
    { d: "M26 46v-5l5-4 5 4v5", paint: "tile-stroke", w: 2.2 },
    { d: "M10 56c4-3 8-3 11 0s8 3 11 0 8-3 11 0 8-3 11 0", paint: "glyph-stroke", w: 3 },
  ],
};

export const OWN_BACKDROP: OwnBackdrop = {
  size: [120, 60],
  paths: ["M-15 8a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0", "M-30 38a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0a15 15 0 0 0 30 0"],
};

/** A fresh copy each call, so a test may change it freely. */
export const ownArtLook = (): Theme =>
  structuredClone({
    light: { paper: "#f7f2ea", surface: "#fffdf9", ink: "#221c17", muted: "#645a50", line: "#e4dbcf", accent: "#a94e27", positive: "#3f6b3a", highlight: "#8a5a00" },
    dark: { paper: "#14110e", surface: "#1d1915", ink: "#efe8df", muted: "#a89c8f", line: "#2e2822", accent: "#e08a5f", positive: "#8fbf7f", highlight: "#d6b45f" },
    headingFont: "lora",
    bodyFont: "inter",
    backdrop: "own",
    hero: "own",
    art: { hero: OWN_HERO, backdrop: OWN_BACKDROP },
  } satisfies Theme);
