/**
 * The neutral default theme inside src/index.css. The built stylesheet carries these values so a page the Worker has
 * not themed (the offline shell before a first visit, a test, Vite dev) is still readable; the Worker overrides them
 * with the trip's own theme on every page (worker/theme-delivery.ts).
 *
 * The values between the `theme-defaults` markers are generated from NEUTRAL_THEME (src/shared/theme-presets.ts):
 *
 *   npx tsx scripts/theme-css.ts          rewrite the regions in src/index.css
 *
 * src/shared/theme.test.ts fails when the file and the theme disagree, and says to run this.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { FONTS, resolveRoles, themeVars } from "../src/shared/theme";
import { NEUTRAL_THEME } from "../src/shared/theme-presets";

export const INDEX_CSS = join(import.meta.dirname, "..", "src", "index.css");
const region = (mode: "light" | "dark") => new RegExp(`(  /\\* theme-defaults:${mode}:begin[^\\n]*\\*/\\n)([\\s\\S]*?)(  /\\* theme-defaults:${mode}:end \\*/)`);

/** The declarations for each region, one per line, exactly as they sit in index.css. */
export function defaultRegions(): { light: string; dark: string } {
  const lines = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `  --${k}: ${v};\n`).join("");
  const shared = themeVars(NEUTRAL_THEME, "light", true);
  return {
    light: lines({
      ...resolveRoles(NEUTRAL_THEME, "light"),
      "font-heading": FONTS[NEUTRAL_THEME.headingFont].stack,
      "font-body": FONTS[NEUTRAL_THEME.bodyFont].stack,
      "backdrop-image": shared["backdrop-image"]!,
      "backdrop-size": shared["backdrop-size"]!,
    }),
    dark: lines(resolveRoles(NEUTRAL_THEME, "dark")),
  };
}

/** The regions as they are in `css` now. */
export function regionsIn(css: string): { light: string; dark: string } | null {
  const l = css.match(region("light"));
  const d = css.match(region("dark"));
  return l && d ? { light: l[2], dark: d[2] } : null;
}

export function withDefaults(css: string): string {
  const want = defaultRegions();
  return css.replace(region("light"), (_m, a, _b, c) => `${a}${want.light}${c}`).replace(region("dark"), (_m, a, _b, c) => `${a}${want.dark}${c}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = readFileSync(INDEX_CSS, "utf8");
  if (!regionsIn(css)) throw new Error("src/index.css has no theme-defaults regions to fill.");
  writeFileSync(INDEX_CSS, withDefaults(css));
  console.log("src/index.css: neutral theme defaults rewritten.");
}
