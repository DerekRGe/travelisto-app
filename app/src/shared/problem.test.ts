/**
 * Placeholder text and the "problem" treatment (roadmap D.5; DESIGN.md, The Problem Rule), checked from the looks' own data and the
 * stylesheet, not by eye.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contrast } from "./color";
import { PROBLEM_MARK } from "./problem-mark";
import { resolveRoles, type Mode, type Theme } from "./theme";
import { GALLERY, NEUTRAL_THEME, PORTAL_THEME } from "./theme-presets";

const CSS = readFileSync(join(import.meta.dirname, "..", "index.css"), "utf8");
const LOOKS: [string, Theme][] = [["the default", NEUTRAL_THEME], ["Travelisto", PORTAL_THEME], ...GALLERY.map((g): [string, Theme] => [g.name, g.theme])];
/** The surfaces a field sits on, or is: the page, a card or sheet, a sunken well. */
const SURFACES = ["paper", "card", "sunken"] as const;

describe("placeholder text (T1)", () => {
  it("there are two gallery looks and the default to check", () => {
    expect(GALLERY.length).toBeGreaterThanOrEqual(2);
  });

  for (const [name, theme] of LOOKS)
    for (const mode of ["light", "dark"] as Mode[])
      it(`reads at 4.5:1 or more on every surface in ${name}, ${mode}`, () => {
        const r = resolveRoles(theme, mode);
        for (const s of SURFACES) {
          const ratio = contrast(r.placeholder!, r[s]!);
          expect(ratio, `placeholder ${r.placeholder} on ${s} ${r[s]}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      });

  it("is nudged from the muted role when the muted role would not read, so a look added later holds too", () => {
    // A look whose muted text is too faint on its sunken wells: the placeholder role darkens until it reads; muted itself is untouched.
    const faint: Theme = { ...NEUTRAL_THEME, light: { ...NEUTRAL_THEME.light, muted: "#7d868f" } };
    const r = resolveRoles(faint, "light");
    expect(r["ink-3"]).toBe("#7d868f");
    for (const s of SURFACES) expect(contrast(r.placeholder!, r[s]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("every field's placeholder is drawn in that role, at full strength (not the browser's faint grey)", () => {
    expect(CSS).toMatch(/::placeholder\s*\{\s*color:\s*var\(--placeholder\);\s*opacity:\s*1;\s*\}/);
  });
});

describe("the problem treatment (P-F6, T6, W-F8)", () => {
  const rules = CSS.slice(CSS.indexOf('.field[aria-invalid="true"]'), CSS.indexOf(".problem-box {"));
  const box = CSS.slice(CSS.indexOf(".problem-box {"), CSS.indexOf("}", CSS.indexOf(".problem-box {")));

  it("marks an invalid field with an edge, and leads its words with a mark", () => {
    expect(rules).toContain("border-color: var(--ink)");
    expect(rules).toMatch(/inset 4px 0 0 var\(--ink\)/);
    expect(rules).toContain(".problem::before");
    expect(rules).toContain("mask: var(--problem-mark)");
    expect(CSS).toContain(`--problem-mark: ${PROBLEM_MARK};`);
  });

  it("does not depend on a look's accent, and adds no colour of its own", () => {
    for (const part of [rules, box]) {
      expect(part).not.toMatch(/accent/);
      expect(part).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i);
      for (const v of part.match(/var\(--[a-z0-9-]+\)/g) ?? []) expect(["var(--ink)", "var(--problem-mark)", "var(--line-strong)", "var(--card)"]).toContain(v);
    }
  });
});
