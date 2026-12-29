/**
 * A trip's own artwork (roadmap 5.17). The first block pins what every look WITHOUT art produces, byte for byte; its snapshot was
 * written before own art existed, so a look with no `art` is served exactly as it was. Then: a look with its own backdrop and drawing
 * passes the check and draws everywhere the built-in art does, and anything but path data and bounded numbers is refused.
 */
import { describe, expect, it } from "vitest";
import { ownArtLook, OWN_BACKDROP, OWN_HERO } from "../test/own-art-look";
import { heroArtOf, heroSvg, logoSvg, markInnerSvg } from "./brand-art";
import { pageTheme, PageThemeSchema, parseTheme, ThemeSchema, themeCss, themeCssForStandalonePage, themeVars, themeVersion, type Theme } from "./theme";
import { ART_LIMITS, backdropImage, backdropTileSvg } from "./theme-art";
import { availableArt, setBackdrop, setHero } from "./theme-edit";
import { GALLERY, NEUTRAL_THEME } from "./theme-presets";

const LOOKS: [string, Theme][] = [["neutral", NEUTRAL_THEME], ...GALLERY.map((g): [string, Theme] => [g.id, g.theme]), ["sealed", { ...GALLERY[0].theme, seal: "QZ", hero: "none", backdrop: "none" }]];

describe("a look without its own art", () => {
  it("produces exactly the output it did before own art existed", () => {
    const out: Record<string, unknown> = {};
    for (const [name, t] of LOOKS) {
      out[name] = {
        css: themeCss(t),
        standalone: themeCssForStandalonePage(t),
        varsLight: themeVars(t, "light", true),
        varsDark: themeVars(t, "dark", false),
        page: pageTheme(t),
        version: themeVersion(t),
        logo: logoSvg({ ...(t.seal ? { seal: t.seal } : {}), hero: t.hero, glyph: "#ffffff", tile: "#123456", size: 44, className: "m" }),
        mark: markInnerSvg({ hero: t.hero, glyph: "var(--on-accent)", tile: "var(--accent)" }),
      };
    }
    expect(out).toMatchSnapshot();
  });
});

/** The reasons a look is refused, as `path: message` lines; empty when it passes. */
const problems = (t: unknown) => {
  const r = ThemeSchema.safeParse(t);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
};
// biome-ignore lint/suspicious/noExplicitAny: a test puts anything at all into the look
type Loose = Record<string, any>;
/** The look with its own art, changed by `f` (on a fresh copy, as plain JSON so anything can be put in). */
const tweak = (f: (t: Loose) => void): Loose => {
  const t = JSON.parse(JSON.stringify(ownArtLook())) as Loose;
  f(t);
  return t;
};

describe("the check: a look with its own art", () => {
  it("passes, and keeps the art exactly", () => {
    expect(problems(ownArtLook())).toEqual([]);
    expect(parseTheme(ownArtLook()).art).toEqual({ hero: OWN_HERO, backdrop: OWN_BACKDROP });
  });

  it("refuses anything in path data but path commands, digits, spaces, commas, dots and minus signs", () => {
    const smuggled = [
      'M0 0"/><script>alert(1)</script>',
      "M0 0L10 10<script>",
      'M0 0" onload="x',
      "M0 0 url(#x)",
      "M0 0</style><style>",
      "M0 0L1e999 0",
      "M1E5 0",
      "M0 0&#x3C;",
      "M0 0 #0",
      "M0 0 50%",
      "M0 0 a:b",
      "M0 0/1",
      "M0 0\nL1 1",
      "L0 0", // must start with a move
      "",
    ];
    for (const d of smuggled) {
      expect(problems(tweak((t) => (t.art.hero.strokes[0] = d))).length, d).toBeGreaterThan(0);
      expect(problems(tweak((t) => (t.art.backdrop.paths[0] = d))).length, d).toBeGreaterThan(0);
      expect(problems(tweak((t) => (t.art.hero.mark[1].d = d))).length, d).toBeGreaterThan(0);
    }
  });

  it("refuses numbers out of bounds, including an exponent that overflows to Infinity, and anything that is not a number", () => {
    const overflow = JSON.parse('{"w": 1e999}').w; // Infinity, as JSON.parse reads it
    expect(overflow).toBe(Number.POSITIVE_INFINITY);
    expect(problems(tweak((t) => (t.art.hero.mark[2].w = overflow)))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[2].w = 9)))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[2].w = "2")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[0].circle = [32, 32, '4"/><script>'])))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.dots[0] = [10, 10, 40])))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.backdrop.size = [8, 60])))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.backdrop.size = [120.5, 60])))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.backdrop.width = 10)))).not.toEqual([]);
  });

  it("refuses an oversized path, too many shapes, and art too big as a whole", () => {
    const long = `M0 0${" l1 1".repeat(400)}`;
    expect(long.length).toBeGreaterThan(ART_LIMITS.pathLength);
    expect(problems(tweak((t) => (t.art.hero.strokes[0] = long)))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.strokes = Array(ART_LIMITS.paths + 1).fill("M0 0h1"))))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.dots = Array(ART_LIMITS.dots + 1).fill([1, 1, 1]))))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark = Array(ART_LIMITS.markNodes + 1).fill({ circle: [32, 32, 4], paint: "glyph-fill" }))))).not.toEqual([]);
    // Each path within its own cap, the whole over the cap:
    const big = `M0 0${" l1 1".repeat(290)}`;
    expect(big.length).toBeLessThanOrEqual(ART_LIMITS.pathLength);
    const tooBig = tweak((t) => (t.art.hero.strokes = Array(10).fill(big)));
    expect(JSON.stringify(tooBig.art).length).toBeGreaterThan(ART_LIMITS.json);
    expect(problems(tooBig).join()).toMatch(/at most 12000/);
  });

  it("refuses an unknown key anywhere in the art, a transform included, and a paint not on the list", () => {
    expect(problems(tweak((t) => (t.art.extra = 1)))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.style = "fill:red")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.dotsTransform = "translate(1 1)")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[1].transform = "scale(2)")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.backdrop.href = "x")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[1].paint = "url(#x)")))).not.toEqual([]);
    expect(problems(tweak((t) => (t.art.hero.mark[1] = { d: "M0 0h1", circle: [1, 1, 1], paint: "glyph-fill" })))).not.toEqual([]);
  });

  it("names the art and the art is named: own needs its art, and art nothing draws is refused", () => {
    expect(problems(tweak((t) => delete t.art.backdrop))).toEqual(['art.backdrop: backdrop "own" needs art.backdrop']);
    expect(problems(tweak((t) => delete t.art.hero))).toEqual(['art.hero: hero "own" needs art.hero']);
    expect(problems(tweak((t) => (t.backdrop = "contours")))).toEqual(['art.backdrop: art.backdrop is drawn only with backdrop "own"']);
    expect(problems(tweak((t) => (t.hero = "ridge")))).toEqual(['art.hero: art.hero is drawn only with hero "own"']);
    expect(problems({ ...NEUTRAL_THEME, art: {} })).toEqual(["art: art with nothing in it"]);
    expect(problems({ ...NEUTRAL_THEME, backdrop: "own" })).not.toEqual([]);
  });
});

describe("drawing a look's own art", () => {
  const look = ownArtLook();

  it("puts the backdrop tile in the stylesheet as a data: image of exactly the tile, and nothing that could leave the declaration", () => {
    const css = themeCss(look);
    const m = css.match(/--backdrop-image:url\("data:image\/svg\+xml,([^"]+)"\);--backdrop-size:120px 60px/);
    expect(m).not.toBeNull();
    expect(decodeURIComponent(m?.[1] ?? "")).toBe(backdropTileSvg(OWN_BACKDROP));
    expect(css).not.toMatch(/[<>\\]|\/\*|@import|expression\(/);
    expect(css.replace(/:root(\[data-theme="dark"\])?\{/g, "").replace(/\}/g, "")).toMatch(/^[a-z0-9#.,;:()"'/ _%+-]*$/i);
    // Between url(" and "): no quote, bracket or parenthesis at all.
    expect(backdropImage(OWN_BACKDROP).slice(5, -2)).not.toMatch(/[<>"'()\\]/);
  });

  it("draws the tile, the drawing, the logo and the page data from the checked shapes only", () => {
    const hero = heroArtOf("own", OWN_HERO);
    expect(hero).not.toBeNull();
    expect({
      tile: backdropTileSvg(OWN_BACKDROP),
      hero: hero && heroSvg(hero, "#a94e27"),
      logo: logoSvg({ hero: "own", own: OWN_HERO, glyph: "#ffffff", tile: "#a94e27" }),
      page: pageTheme(look),
      css: themeCss(look),
    }).toMatchSnapshot();
    expect(logoSvg({ hero: "own", own: OWN_HERO, glyph: "#fff", tile: "#000" })).toContain('<path d="M8 50C16 44 22 35 32 33S50 39 56 50Z" fill="#fff"/>');
    // Seal letters still win over any drawing; a look whose own drawing is missing shows the plain ring.
    expect(markInnerSvg({ seal: "AB", hero: "own", own: OWN_HERO, glyph: "#fff", tile: "#000" })).toMatch(/>AB<\/text>$/);
    expect(markInnerSvg({ hero: "own", glyph: "#fff", tile: "#000" })).toBe(markInnerSvg({ hero: "none", glyph: "#fff", tile: "#000" }));
  });

  it("carries the drawing in the page's data block, readable by the app, and only when the drawing is the look's own", () => {
    const page = pageTheme(look);
    expect(page.art).toEqual(OWN_HERO);
    expect(PageThemeSchema.parse(JSON.parse(JSON.stringify(page)))).toEqual(page);
    expect(pageTheme(setHero(look, "ridge")).art).toBeUndefined();
  });

  it("a backdrop of its own reaches the picker's preview through the same variables as the page", () => {
    expect(themeVars(look, "light", true)["backdrop-image"]).toBe(backdropImage(OWN_BACKDROP));
    expect(themeVars(look, "light", true)["backdrop-size"]).toBe("120px 60px");
    expect(themeVars(look, "dark", false)["backdrop-image"]).toBeUndefined();
  });

  it("themeVersion changes when the art does", () => {
    expect(themeVersion(tweak((t) => (t.art.backdrop.paths[0] = "M0 8h120")) as Theme)).not.toBe(themeVersion(look));
    expect(themeVersion(tweak((t) => (t.art.hero.mark[0].circle = [44, 19, 6])) as Theme)).not.toBe(themeVersion(look));
    expect(themeVersion(ownArtLook())).toBe(themeVersion(look));
  });
});

describe("choosing in the picker", () => {
  const look = ownArtLook();

  it("a built-in backdrop or drawing drops the art it replaces, and the look still passes", () => {
    const t1 = setBackdrop(look, "lattice");
    expect(t1.art).toEqual({ hero: OWN_HERO });
    expect(problems(t1)).toEqual([]);
    const t2 = setHero(t1, "cloud");
    expect("art" in t2).toBe(false);
    expect(problems(t2)).toEqual([]);
  });

  it("the look's own comes back from the start it was chosen from, until saved", () => {
    const plain = setHero(setBackdrop(look, "none"), "none");
    expect(availableArt(plain, look.art)).toEqual({ hero: OWN_HERO, backdrop: OWN_BACKDROP });
    const back = setHero(setBackdrop(plain, "own", look.art), "own", look.art);
    expect(back).toEqual(look);
    // Without art to bring back, "own" changes nothing.
    expect(setBackdrop(NEUTRAL_THEME, "own")).toBe(NEUTRAL_THEME);
  });
});
