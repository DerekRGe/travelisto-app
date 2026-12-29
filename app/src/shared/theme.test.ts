/**
 * Themes (roadmap 1.4): the schema refuses anything that could not be written safely into a page, the contrast rule
 * refuses unreadable looks, the gallery's presets are valid and reproduce the apps they came from, and the stylesheet's
 * neutral defaults and the palette-free token names cannot drift.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultRegions, INDEX_CSS, regionsIn } from "../../scripts/theme-css";
import { galleryInsertSql, MIGRATION } from "../../scripts/theme-migration";
import { contrast, ensureContrast, mix } from "./color";
import { HERO_ART, logoSvg, markInnerSvg } from "./brand-art";
import { BACKDROPS, contrastProblems, FONTS, parseTheme, PALETTE_KEYS, resolveRoles, themeCss, themeCssForStandalonePage, themeVersion, type Theme } from "./theme";
import { GALLERY, NEUTRAL_THEME } from "./theme-presets";
import { ruleRegex } from "../../scripts/trip-neutral";
import { DENY, PRIVATE_RULES_IN_USE } from "../../scripts/trip-neutral.rules";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const fixture = (): Theme => clone(NEUTRAL_THEME);

describe("the schema", () => {
  it("accepts the neutral theme and every gallery preset", () => {
    expect(() => parseTheme(NEUTRAL_THEME)).not.toThrow();
    for (const g of GALLERY) expect(() => parseTheme(g.theme), g.id).not.toThrow();
  });

  it.each([
    ["a colour that is not #rrggbb", (t: any) => (t.light.accent = "red")],
    ["a short hex", (t: any) => (t.light.accent = "#fff")],
    ["a colour that smuggles CSS", (t: any) => (t.dark.paper = "#000000;} body{display:none")],
    ["a colour that smuggles markup", (t: any) => (t.light.line = '#000000"></style><script>alert(1)</script>')],
    ["a font that is not shipped", (t: any) => (t.headingFont = "comic-sans")],
    ["a font written as a stack", (t: any) => (t.bodyFont = "Inter Variable")],
    ["a backdrop that is not in the library", (t: any) => (t.backdrop = "../../etc")],
    ["a hero that is not in the library", (t: any) => (t.hero = "mountain")],
    ["seal letters in lower case", (t: any) => (t.seal = "ab")],
    ["a one-letter seal", (t: any) => (t.seal = "A")],
    ["a four-letter seal", (t: any) => (t.seal = "ABCD")],
    ["a seal with markup", (t: any) => (t.seal = "<b>")],
    ["an unknown field", (t: any) => (t.extra = 1)],
    ["an unknown palette role", (t: any) => (t.light.sparkle = "#ffffff")],
    ["an override that is not a known role", (t: any) => (t.overrides = { light: { "font-heading": "#ffffff" } })],
    ["an override that is not a colour", (t: any) => (t.overrides = { light: { sunken: "url(x)" } })],
    ["a missing palette role", (t: any) => delete t.dark.ink],
  ])("refuses %s", (_name, mutate) => {
    const t = fixture();
    mutate(t);
    expect(() => parseTheme(t)).toThrow(/Invalid theme/);
  });

  it("accepts a seal of two or three capital letters and a hero of none", () => {
    expect(parseTheme({ ...fixture(), seal: "AB", hero: "none" }).seal).toBe("AB");
    expect(parseTheme({ ...fixture(), seal: "ABC" }).seal).toBe("ABC");
  });
});

describe("the contrast rule", () => {
  it("refuses a theme whose text is unreadable on its page, in either mode, and says which", () => {
    const grey = fixture();
    grey.light.ink = "#c8c8c8"; // light grey on near-white
    expect(contrastProblems(grey).join("\n")).toMatch(/light: text on the page has contrast/);
    expect(() => parseTheme(grey)).toThrow(/text on the page/);
    const dark = fixture();
    dark.dark.ink = "#2a2a2a"; // dark grey on a dark page
    expect(() => parseTheme(dark)).toThrow(/dark: text on the page/);
  });

  it("refuses unreadable muted text and unreadable text on cards", () => {
    const t = fixture();
    t.light.muted = "#d0d0d0";
    expect(contrastProblems(t).some((p) => p.includes("muted text"))).toBe(true);
    const u = fixture();
    u.light.surface = "#303030"; // dark cards under dark ink
    expect(contrastProblems(u).some((p) => p.includes("text on cards"))).toBe(true);
  });

  it("makes any accent colour readable as words and under button text, however pale or mid-toned", () => {
    for (const accent of ["#ffeb3b", "#808080", "#00ff00", "#ff00ff", "#0000ff", "#ffffff", "#000000"]) {
      const t = fixture();
      t.light.accent = accent;
      t.dark.accent = accent;
      expect(contrastProblems(t), accent).toEqual([]);
      const light = resolveRoles(t, "light");
      expect(contrast(light["accent-text"], light.paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light["on-accent"], light["accent-fill"])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("checks the colours people see, including a pinned override", () => {
    const t = fixture();
    t.overrides = { light: { "accent-text": "#f0f0f0" } };
    expect(() => parseTheme(t)).toThrow(/accent words on the page/);
  });

  it("colour maths: ensureContrast moves towards the target only as far as needed", () => {
    expect(ensureContrast("#000000", ["#ffffff"], 4.5, "#000000")).toBe("#000000");
    const moved = ensureContrast("#aaaaaa", ["#ffffff"], 4.5, "#000000");
    expect(contrast(moved, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mix(moved, "#ffffff", 0.04), "#ffffff")).toBeLessThan(4.6);
  });
});

describe("the gallery's presets", () => {
  // Without the private rules file the real trips' words are unknown here, so this would pass for nothing: it is skipped, visibly, instead.
  it.skipIf(!PRIVATE_RULES_IN_USE)("hold no real trip's word (skipped: no private rules file on this machine)", () => {
    const text = JSON.stringify(GALLERY);
    for (const rule of DENY) expect(text, rule.id).not.toMatch(ruleRegex(rule));
  });

  it("are looks only: no trip, place or person in an id, a name or the theme", () => {
    const text = JSON.stringify(GALLERY);
    for (const word of ["testland", "sintra", "alex", "blair", "casey"]) expect(text.toLowerCase(), word).not.toContain(word);
  });

  it("are the two first looks, under neutral ids", () => {
    expect(GALLERY.map((g) => g.id)).toEqual(["teal-contours", "vermilion-lattice"]);
  });

  it("reproduce the colours of the apps they came from, to the last hex digit", () => {
    const teal = resolveRoles(GALLERY[0].theme, "light");
    expect([teal.paper, teal.card, teal.accent, teal["accent-fill"], teal["accent-text"], teal.positive, teal.highlight, teal["on-accent"], teal["tone-red"]]).toEqual([
      "#f2f5f2", "#ffffff", "#0b6a78", "#0b6a78", "#0b6a78", "#2e6a3b", "#77580f", "#ffffff", "#5d7330",
    ]);
    const tealDark = resolveRoles(GALLERY[0].theme, "dark");
    expect([tealDark.paper, tealDark.card, tealDark.accent, tealDark["accent-text"], tealDark["on-accent"]]).toEqual(["#0c1316", "#16212a", "#4cb5c4", "#7fd3de", "#04191d"]);
    const red = resolveRoles(GALLERY[1].theme, "light");
    expect([red.paper, red.accent, red["accent-fill-hover"], red["accent-text"], red.positive, red["on-accent"], red["tone-red"]]).toEqual(["#f7f3ea", "#c8372d", "#ab2c23", "#b83329", "#2a7061", "#fffaf2", "#b4473b"]);
  });

  it("use fonts, a backdrop and a hero that exist", () => {
    for (const g of GALLERY) {
      expect(FONTS[g.theme.headingFont]).toBeDefined();
      expect(g.theme.backdrop !== "own" && BACKDROPS[g.theme.backdrop]).toBeTruthy();
      expect(g.theme.hero === "none" || (g.theme.hero !== "own" && HERO_ART[g.theme.hero])).toBeTruthy();
    }
  });

  it("are the same JSON the migration seeds (rewrite it with: npx tsx scripts/theme-migration.ts)", () => {
    expect(readFileSync(MIGRATION, "utf8")).toContain(galleryInsertSql());
  });
});

describe("the CSS a page gets", () => {
  const css = themeCss(GALLERY[1].theme);

  it("has light on :root, dark under [data-theme=dark], and the trip's fonts and backdrop", () => {
    expect(css).toMatch(/^:root:root\{color-scheme:light;--paper:#f7f3ea;/);
    expect(css).toContain(':root[data-theme="dark"]{color-scheme:dark;--paper:#141311;');
    expect(css).toContain('--font-heading:"Newsreader Variable", Georgia, serif');
    expect(css).toContain('--backdrop-image:url("/motifs/lattice.svg")');
  });

  it("contains only property declarations of known shape: nothing that could close the block or open another", () => {
    for (const theme of [NEUTRAL_THEME, ...GALLERY.map((g) => g.theme)]) {
      const out = themeCss(theme);
      expect(out).not.toMatch(/[<>\\]|\/\*|@import|expression\(/);
      expect(out.replace(/:root(\[data-theme="dark"\])?\{/g, "").replace(/\}/g, "")).toMatch(/^[a-z0-9#.,;:()"'/ _%-]*$/i);
    }
  });

  it("switches the backdrop off by zeroing its strength, not by leaving a flat tint", () => {
    const t = { ...fixture(), backdrop: "none" as const };
    expect(themeCss(t)).toContain("--backdrop-image:none");
    expect(themeCss(t).match(/--motif:0;/g)).toHaveLength(2);
  });

  it("is the standalone version too, with dark following the device", () => {
    expect(themeCssForStandalonePage(NEUTRAL_THEME)).toContain("@media (prefers-color-scheme:dark){:root{color-scheme:dark;");
  });

  it("themeVersion changes when the theme does, and only then", () => {
    expect(themeVersion(NEUTRAL_THEME)).toBe(themeVersion(fixture()));
    expect(themeVersion({ ...fixture(), seal: "AB" })).not.toBe(themeVersion(NEUTRAL_THEME));
  });
});

describe("the stylesheet", () => {
  const css = readFileSync(INDEX_CSS, "utf8");

  it("carries the neutral default theme, exactly as generated (fix with: npx tsx scripts/theme-css.ts)", () => {
    expect(regionsIn(css)).toEqual(defaultRegions());
  });

  it("has no colour of any trip in its default theme: every themed role is a role name", () => {
    expect(Object.keys(resolveRoles(NEUTRAL_THEME, "light")).sort()).toEqual(Object.keys(resolveRoles(NEUTRAL_THEME, "dark")).sort());
    for (const key of PALETTE_KEYS) expect(typeof NEUTRAL_THEME.light[key]).toBe("string");
  });
});

/** Source files under `dir`, tests and this check excluded. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(tsx?|css|html|js)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe("role names, not palette names", () => {
  it("no variable or utility is named after a colour of one trip's palette (vermilion, jade, gold)", () => {
    const root = join(import.meta.dirname, "..", "..");
    const bad: string[] = [];
    // `--tone-gold` is a type colour for icon tiles, not the palette's gold: only a bare `--gold` or a gold utility is wrong.
    const re = /--(?:vermilion|jade|gold)\b|var\(--(?:vermilion|jade|gold)|(?:^|[^a-z-])(?:text|bg|border|ring|fill|stroke|from|via|to|divide|outline|decoration|shadow|accent|caret)-(?:vermilion|jade|gold)\b|(?:--color-|--background-color-|--text-color-)(?:vermilion|jade|gold)/;
    for (const dir of ["src", "worker", "scripts", "public", "e2e"]) {
      for (const file of sources(join(root, dir))) {
        readFileSync(file, "utf8").split("\n").forEach((line, i) => {
          if (re.test(line)) bad.push(`${file.slice(root.length + 1)}:${i + 1}: ${line.trim().slice(0, 90)}`);
        });
      }
    }
    expect(bad, "A palette-named colour came back. Use the role: accent, positive, highlight (src/index.css header).").toEqual([]);
  });
});

describe("pattern and place names in components", () => {
  it("no class or comment in the app's components names one trip's pattern (contours, lattice, alps)", () => {
    const root = join(import.meta.dirname, "..", "components");
    const bad: string[] = [];
    for (const file of sources(root)) readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (/contours|lattice|\balps\b|home-alps/i.test(line)) bad.push(`${file.slice(root.length + 1)}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
    expect(bad, "Components use the neutral names: motif-backdrop, home-backdrop, home-hero-art (src/index.css).").toEqual([]);
  });
});

describe("the drawings", () => {
  it("draw a logo from seal letters, from a hero's mark, or as a generic ring, in the colours they are given", () => {
    expect(logoSvg({ seal: "AB", glyph: "#ffffff", tile: "#000000" })).toMatch(/<text[^>]*fill="#ffffff"[^>]*>AB<\/text>/);
    expect(markInnerSvg({ hero: "ridge", glyph: "#fff", tile: "#000" })).toContain("<path");
    expect(markInnerSvg({ hero: "none", glyph: "#fff", tile: "#000" })).toContain("<circle");
    expect(markInnerSvg({ seal: "<b>", glyph: "#fff", tile: "#000" })).toContain("&lt;b&gt;");
  });
});
