/**
 * The theme picker's arithmetic (roadmap 4.2): one light colour changed makes a whole valid theme, the contrast rules gate what can be
 * saved, a gallery name is a short plain label, and a custom theme in the setup form is checked field by field.
 */
import { describe, expect, it } from "vitest";
import { contrast } from "./color";
import { contrastFailures, parseTheme, resolveRoles, themeCss, themeVars, type Theme } from "./theme";
import { checkLookName, editColour, newLookKey, normalSeal, setBackdrop, setFont, setHero, setSeal } from "./theme-edit";
import { GALLERY, NEUTRAL_THEME } from "./theme-presets";
import { TripSetupSchema, setupFieldErrors } from "./trip-setup";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe("editColour", () => {
  it("changes the light colour and leaves the argument alone", () => {
    const before = clone(NEUTRAL_THEME);
    const next = editColour(NEUTRAL_THEME, "accent", "#a02060");
    expect(next.light.accent).toBe("#a02060");
    expect(NEUTRAL_THEME).toEqual(before);
  });

  it("derives the dark colour from the light one: a lighter accent that reads on the dark page", () => {
    const next = editColour(NEUTRAL_THEME, "accent", "#a02060");
    expect(next.dark.accent).not.toBe(NEUTRAL_THEME.dark.accent);
    expect(contrast(next.dark.accent, next.dark.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(next.dark.accent, next.dark.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("an edit from every gallery look and every role stays a valid theme (the schema, contrast included)", () => {
    for (const start of [NEUTRAL_THEME, ...GALLERY.map((g) => g.theme)]) {
      for (const [role, hex] of [["accent", "#7a2a9a"], ["accent", "#d35400"], ["positive", "#1b6b3a"], ["highlight", "#7a5500"], ["paper", "#fbf6ea"], ["surface", "#fffdf8"], ["ink", "#101820"]] as const) {
        const next = editColour(start, role, hex);
        expect(contrastFailures(next), `${role} ${hex}`).toEqual([]);
        expect(() => parseTheme(next), `${role} ${hex}`).not.toThrow();
      }
    }
  });

  it("changing the page colour carries the muted text and the lines with it", () => {
    const next = editColour(NEUTRAL_THEME, "paper", "#fbf6ea");
    expect(next.light.line).not.toBe(NEUTRAL_THEME.light.line);
    expect(contrast(next.light.muted, next.light.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(next.dark.muted, next.dark.paper)).toBeGreaterThanOrEqual(4.5);
  });

  it("drops the hand-tuned colours that depend on what changed, and keeps the others", () => {
    const start = GALLERY[0].theme;
    expect(start.overrides?.dark?.["accent-text"]).toBeDefined();
    const next = editColour(start, "accent", "#a02060");
    expect(next.overrides?.dark?.["accent-text"]).toBeUndefined();
    expect(next.overrides?.dark?.["on-accent"]).toBeUndefined();
    expect(next.overrides?.light?.["card-edge"]).toBe(start.overrides?.light?.["card-edge"]);
    // so the new accent is what the resolved roles say
    expect(resolveRoles(next, "light").accent).toBe("#a02060");
    expect(resolveRoles(next, "dark")["accent-text"]).not.toBe("#7fd3de");
  });
});

describe("contrast gating", () => {
  it("a text colour too close to the page is reported, in the light mode, with the pair named", () => {
    const next = editColour(NEUTRAL_THEME, "ink", "#d0d4d8");
    const failures = contrastFailures(next);
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((f) => f.mode === "light" && f.text === "ink" && f.on === "paper")).toBe(true);
    expect(failures.every((f) => f.ratio < f.min)).toBe(true);
    expect(() => parseTheme(next)).toThrow(/contrast/);
  });

  it("a readable edit has no failures", () => {
    expect(contrastFailures(editColour(NEUTRAL_THEME, "accent", "#a02060"))).toEqual([]);
  });
});

describe("the other controls", () => {
  it("sets fonts, the backdrop and the drawing from their lists", () => {
    const t = setHero(setBackdrop(setFont(setFont(NEUTRAL_THEME, "headingFont", "lora"), "bodyFont", "newsreader"), "lattice"), "cloud");
    expect(t).toMatchObject({ headingFont: "lora", bodyFont: "newsreader", backdrop: "lattice", hero: "cloud" });
    expect(() => parseTheme(t)).not.toThrow();
  });

  it("the seal is capital letters, two or three; fewer is no seal", () => {
    expect(normalSeal("ab1c-d")).toBe("ABC");
    expect(setSeal(NEUTRAL_THEME, "q").seal).toBeUndefined();
    expect(setSeal(NEUTRAL_THEME, "qw").seal).toBe("QW");
    expect(setSeal(setSeal(NEUTRAL_THEME, "qw"), "").seal).toBeUndefined();
  });
});

describe("the preview and the page share one function", () => {
  it("the page's CSS is made of themeVars: every variable of both modes is in it, with the same value", () => {
    const theme = GALLERY[0].theme;
    const css = themeCss(theme);
    const lightVars = Object.entries(themeVars(theme, "light", true));
    const darkVars = Object.entries(themeVars(theme, "dark", false));
    expect(lightVars).not.toHaveLength(0);
    expect(darkVars).not.toHaveLength(0);
    for (const [k, v] of lightVars) expect(css, `light ${k}`).toContain(`--${k}:${v}`);
    for (const [k, v] of darkVars) expect(css, `dark ${k}`).toContain(`--${k}:${v}`);
  });

  it("a theme with no backdrop switches the pattern off in both modes", () => {
    const t: Theme = { ...NEUTRAL_THEME, backdrop: "none" };
    expect(themeVars(t, "light", true).motif).toBe("0");
    expect(themeVars(t, "dark", true).motif).toBe("0");
  });
});

describe("gallery names", () => {
  it("accepts a short plain name and tidies its spaces", () => {
    expect(checkLookName("  Sea   glass ")).toEqual({ ok: true, name: "Sea glass" });
  });
  it.each([
    ["", "empty"],
    ["   ", "empty"],
    [42, "empty"],
    ["x".repeat(41), "too_long"],
    ["<b>bold</b>", "characters"],
    ["a & b", "characters"],
    ['say "hi"', "characters"],
    ["bell\u0007here", "characters"],
    ["back\\slash", "characters"],
  ] as const)("refuses %j", (typed, problem) => {
    expect(checkLookName(typed)).toEqual({ ok: false, problem });
  });
  it("makes a new key each time, in the form the gallery allows", () => {
    const a = newLookKey();
    expect(a).toMatch(/^look-[0-9a-f]{12}$/);
    expect(newLookKey()).not.toBe(a);
    expect(GALLERY.map((g) => g.id)).not.toContain(a);
  });
});

describe("a custom theme in the setup form", () => {
  const form = (theme: unknown) => ({
    name: "Sample",
    address: "sample-walk",
    where: { country: "Portugal", places: [] },
    when: { kind: "unsure", windowStart: "2027-02-22", windowEnd: "2027-03-20" },
    timeZone: "UTC",
    currency: "USD",
    languages: ["en"],
    people: [],
    pace: "balanced",
    budget: "moderate",
    theme,
  });
  const errors = (theme: unknown) => {
    const r = TripSetupSchema.safeParse(form(theme));
    return r.success ? {} : setupFieldErrors(r.error);
  };

  it("takes a gallery key, nothing, or a whole valid theme", () => {
    expect(errors("teal-contours")).toEqual({});
    expect(errors(null)).toEqual({});
    expect(errors(undefined)).toEqual({});
    expect(errors(editColour(NEUTRAL_THEME, "accent", "#a02060"))).toEqual({});
  });
  it("names the field of a value that is not allowed", () => {
    const bad = clone(NEUTRAL_THEME) as Record<string, unknown>;
    bad.headingFont = "comic-sans";
    expect(Object.keys(errors(bad))).toContain("theme.headingFont");
    const css = clone(NEUTRAL_THEME);
    css.light.accent = "#000000;} body{display:none";
    expect(Object.keys(errors(css))).toContain("theme.light.accent");
  });
  it("refuses a pair of colours that does not read, as a contrast problem on the theme", () => {
    expect(errors(editColour(NEUTRAL_THEME, "ink", "#d0d4d8"))).toEqual({ theme: "contrast" });
  });
  it("refuses a key that is not a key and a value that is not a theme", () => {
    expect(errors("Not A Key")).toEqual({ theme: "theme" });
    expect(Object.keys(errors(7))).toContain("theme");
    expect(Object.keys(errors([]))).toContain("theme");
  });
});
