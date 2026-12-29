/**
 * The gallery's first looks, and the neutral default. Each preset is only a look: it names no trip, place or
 * person (CLAUDE.md rule 3). They were made by reading the earlier per-trip apps' stylesheets: the eight stored colours per
 * mode are the ones those apps used, and `overrides` pins the hand-tuned derived colours that the arithmetic in
 * theme.ts does not reproduce exactly, so a trip on a preset looks as the app did before themes existed.
 *
 * The same JSON is seeded into the `themes` table by migrations/0050_themes.shared.sql. This file owns it: a test
 * (worker/themes.test.ts) fails if the migration drifts, and `npx tsx scripts/theme-migration.ts` rewrites it.
 */
import type { Theme } from "./theme";

/** What an un-themed page uses (and what the built stylesheet defaults to): readable, and no trip's look. */
export const NEUTRAL_THEME: Theme = {
  light: { paper: "#f5f6f7", surface: "#ffffff", ink: "#14181c", muted: "#566069", line: "#dde1e5", accent: "#2a5db0", positive: "#2e6a3b", highlight: "#8a5a00" },
  dark: { paper: "#0f1215", surface: "#181c21", ink: "#e6e9ec", muted: "#98a1aa", line: "#262c33", accent: "#6ea0f0", positive: "#7cc48b", highlight: "#d6b45f" },
  headingFont: "inter",
  bodyFont: "inter",
  backdrop: "contours",
  hero: "ridge",
};

/**
 * Travelisto's own look: the portal and the sign-in pages. Ink on warm paper, with no colour of its own, so the only colour on the
 * trips page is each trip's. It shares the trip app's parts (a serif heading over Inter, the same cards and seal tile) so a person who
 * opens a trip can tell it is the same app, without the portal wearing any trip's look. No trip backdrop: the portal draws its own
 * travel doodles (src/shared/doodles.svg) behind the page.
 */
export const PORTAL_THEME: Theme = {
  light: { paper: "#f6f5f2", surface: "#ffffff", ink: "#15191c", muted: "#5b6168", line: "#e4e2dd", accent: "#15191c", positive: "#2e6a3b", highlight: "#8a5a00" },
  dark: { paper: "#101214", surface: "#181b1e", ink: "#ebe9e4", muted: "#9ea3a8", line: "#272b2f", accent: "#ebe9e4", positive: "#7cc48b", highlight: "#d6b45f" },
  // A black button cannot darken on hover, so it lightens a little instead.
  overrides: { light: { "accent-fill-hover": "#343a40", "accent-strong": "#343a40" } },
  headingFont: "fraunces",
  bodyFont: "inter",
  backdrop: "none",
  hero: "ridge",
};

export interface GalleryEntry {
  id: string;
  name: string;
  theme: Theme;
}

export const GALLERY: GalleryEntry[] = [
  {
    id: "teal-contours",
    name: "Teal and contour lines",
    theme: {
      light: {
        paper: "#f2f5f2",
        surface: "#ffffff",
        ink: "#13201c",
        muted: "#566760",
        line: "#dbe3de",
        accent: "#0b6a78",
        positive: "#2e6a3b",
        highlight: "#77580f"
      },
      dark: {
        paper: "#0c1316",
        surface: "#16212a",
        ink: "#e4ece9",
        muted: "#8a9a95",
        line: "#1f2b31",
        accent: "#4cb5c4",
        positive: "#7cc48b",
        highlight: "#d6b45f"
      },
      headingFont: "fraunces",
      bodyFont: "inter",
      backdrop: "contours",
      hero: "ridge",
      overrides: {
        light: {
          "card-edge": "#cdd8d2",
          sunken: "#e6ece8",
          "ink-2": "#3a4a45",
          "line-strong": "#c2cec7",
          "control-edge": "#7a8a83",
          "accent-strong": "#08535e",
          "accent-soft": "#d8ecef",
          "accent-fill-hover": "#08535e",
          "positive-soft": "#dcebdc",
          "highlight-soft": "#f2e7c4",
          "fin-booked": "#24572f",
          "fin-quoted": "#4f8c5a",
          "fin-est": "#b0d1b2"
        },
        dark: {
          "card-edge": "#2c3b44",
          sunken: "#091013",
          "ink-2": "#b3c1bc",
          "line-strong": "#33434b",
          "control-edge": "#6f8a92",
          "accent-strong": "#7fd3de",
          "accent-soft": "#123139",
          "accent-text": "#7fd3de",
          "accent-fill-hover": "#7fd3de",
          "positive-soft": "#16301e",
          "highlight-soft": "#30291a",
          "on-accent": "#04191d",
          "fin-booked": "#9fd8a9",
          "fin-quoted": "#5a9a66",
          "fin-est": "#2b4a31"
        }
      }
    },
  },
  {
    id: "vermilion-lattice",
    name: "Vermilion and lattice",
    theme: {
      light: {
        paper: "#f7f3ea",
        surface: "#ffffff",
        ink: "#1d1b17",
        muted: "#655e51",
        line: "#e4ddcf",
        accent: "#c8372d",
        positive: "#2a7061",
        highlight: "#785d1c"
      },
      dark: {
        paper: "#141311",
        surface: "#24211d",
        ink: "#ede6d8",
        muted: "#9a9282",
        line: "#433e37",
        accent: "#d94a3e",
        positive: "#62b8a1",
        highlight: "#d4b062"
      },
      headingFont: "newsreader",
      bodyFont: "inter",
      backdrop: "lattice",
      hero: "cloud",
      overrides: {
        light: {
          "card-edge": "#d8cfbc",
          sunken: "#efe9dc",
          "ink-2": "#4b463e",
          "line-strong": "#cfc6b3",
          "control-edge": "#8c8270",
          "accent-soft": "#f6e2db",
          "accent-text": "#b83329",
          "accent-fill-hover": "#ab2c23",
          positive: "#2a7061",
          "positive-soft": "#dcece5",
          "positive-fill": "#2a7061",
          "highlight-soft": "#f1e7cb",
          "on-accent": "#fffaf2",
          "tone-red": "#b4473b",
          "tone-gold": "#9a7428",
          "tone-clay": "#a8613a",
          "tone-plum": "#865078",
          "tone-blue": "#3f6896",
          "tone-teal": "#3f7d86",
          "tone-sand": "#84775f",
          "tone-ink": "#4b463e",
          "fin-booked": "#1f5a4e",
          "fin-quoted": "#4b8f80",
          "fin-est": "#a9cec1"
        },
        dark: {
          "card-edge": "#4a443c",
          sunken: "#0f0e0c",
          "ink-2": "#c0b7a6",
          "line-strong": "#5c554b",
          "control-edge": "#7f7869",
          "accent-soft": "#3a1f1b",
          "accent-text": "#ef6e61",
          "accent-fill": "#c8372d",
          "accent-fill-hover": "#ab2c23",
          "positive-soft": "#16302a",
          "positive-fill": "#2f7a6a",
          "highlight-soft": "#33291a",
          "highlight-fill": "#785d1c",
          "on-accent": "#fffaf2",
          "tone-red": "#e08377",
          "tone-plum": "#c58db6",
          "tone-blue": "#82a7d6",
          "tone-teal": "#7bb7bf",
          "tone-sand": "#b9ab90",
          "tone-ink": "#c0b7a6",
          "fin-booked": "#94dcc6",
          "fin-quoted": "#4a9886",
          "fin-est": "#2c5249"
        }
      }
    },
  },
];
