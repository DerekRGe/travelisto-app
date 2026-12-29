import { FONTS, type Theme } from "../../src/shared/theme";
import { contentRoot } from "../content-root";
import { tripLook } from "../trip-seed";

/**
 * What the smoke suite's primary trip should look like: the look its plan folder seeds (`tripLook` in scripts/trip-seed.ts; each fixture trip
 * has its own theme.json), so the assertions follow the fixture rather than repeating its colours and fonts.
 */
const theme: Theme = tripLook(contentRoot()).theme;

/** `#rrggbb` as the browser computes it. */
const rgbOf = (hex: string) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

/** A font's file name stem as @fontsource names its files (`m-plus-1-latin-wght-normal.woff2`). */
const fileStem = (family: string) => family.replace(/ Variable$/, "").toLowerCase().replaceAll(" ", "-");

const heading = FONTS[theme.headingFont].family;
const body = FONTS[theme.bodyFont].family;

export const PRIMARY_LOOK = {
  accent: theme.light.accent,
  paper: rgbOf(theme.light.paper),
  themeColor: theme.light.paper,
  darkPaper: rgbOf(theme.dark.paper),
  darkThemeColor: theme.dark.paper,
  /** The two families the trip's pages load. */
  families: [...new Set([heading, body])],
  heading,
  /** File name stems of the trip's own fonts: no other font file may be downloaded. */
  fileStems: [...new Set([fileStem(heading), fileStem(body)])],
  /** Every other font the build carries, which this trip never loads. */
  otherFamilies: Object.values(FONTS).map((f) => f.family).filter((f) => f !== heading && f !== body),
  /** Whether the backdrop is the look's own tile (a data URL in `--backdrop-image`) rather than a built-in file. */
  ownBackdrop: theme.backdrop === "own",
};
