/**
 * Text grows with the reader's text size (roadmap D.18): every font size in the stylesheets is in rem (or em), never px.
 *
 * A browser's or phone's text-size setting changes the root font size; a size in rem follows it, a size in px does not. This
 * fails on a px value in a `font-size`, a `font` shorthand or a `--text-*` size token in `src/index.css` or
 * `src/portal/portal.css`. Write the size in rem (px / 16: 13px is 0.8125rem). A size that truly has to stay in px is listed in
 * ALLOW by its selector, with the reason; an entry that no longer matches anything fails too, so the list only shrinks.
 * Sizes written in code are `no-raw-style-values.test.ts`'s.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");
const FILES = ["src/index.css", "src/portal/portal.css"];

/** Selectors allowed a px font size, and why. Each entry is a decision. */
const ALLOW: Record<string, string> = {
  ".map-pin":
    "The number inside a map pin: the pin is a fixed 26px drawing, and MapView's label placement (pinPx) measures pins in px, so its number stays the size of the drawing, as an icon does.",
  ".tab-label":
    "The phone tab bar's labels grow with the text size up to 16px and no further (min(0.75rem, 16px)): five labels and their icons share a 320px phone's width, as a phone's own tab bar stops growing.",
};

type PxFontSize = { selector: string; property: string; value: string; line: number };

/** Every font size in px in a stylesheet, with the selector of the rule it is in. */
function pxFontSizes(css: string): PxFontSize[] {
  // Comments out, newlines kept, so line numbers still match the file.
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const out: PxFontSize[] = [];
  const decl = /(?<=^|[;{\s])(font-size|font|--text-[\w-]+)\s*:\s*([^;{}]*)/g;
  for (const m of text.matchAll(decl)) {
    const value = m[2].replace(/\s+/g, " ").trim();
    if (!/(?<![\w.-])\d*\.?\d+px\b/.test(value)) continue;
    const before = text.slice(0, m.index);
    const open = before.lastIndexOf("{");
    const head = before.slice(0, open);
    const selector = head
      .slice(Math.max(head.lastIndexOf("}"), head.lastIndexOf("{"), head.lastIndexOf(";")) + 1)
      .replace(/\s+/g, " ")
      .trim();
    out.push({ selector, property: m[1], value, line: before.split("\n").length });
  }
  return out;
}

const found = FILES.flatMap((file) => pxFontSizes(readFileSync(join(APP, file), "utf8")).map((f) => ({ file, ...f })));

describe("font sizes in the stylesheets are in rem, so text grows with the reader's text size (roadmap D.18)", () => {
  it("finds a px size in each form it looks for, and not a rem one", () => {
    const css = `.a { font-size: 13px; }\n.b {\n  font:\n    600 12px/1.3 var(--font-sans);\n}\n@theme inline {\n  --text-meta: 13px;\n  --text-copy: 0.9375rem;\n}\n.c { font-size: 0.75rem; line-height: 20px; }`;
    expect(pxFontSizes(css).map((f) => [f.selector, f.property, f.line])).toEqual([
      [".a", "font-size", 1],
      [".b", "font", 3],
      ["@theme inline", "--text-meta", 7],
    ]);
  });

  it("reads past comments", () => {
    expect(pxFontSizes(`/* font-size: 12px */\n.a { font-size: 1rem; /* was 16px */ }`)).toEqual([]);
  });

  it("src/index.css and src/portal/portal.css have none outside the allow-list", () => {
    const bad = found.filter((f) => !ALLOW[f.selector]).map((f) => `${f.file}:${f.line} ${f.selector} { ${f.property}: ${f.value} }`);
    expect(
      bad,
      "A font size in px does not grow with the reader's text size. Write it in rem (px / 16: 12px is 0.75rem, 13px 0.8125rem, 15px 0.9375rem, 16px 1rem). Only if it truly must stay in px, add its selector to ALLOW in scripts/no-px-font-sizes.test.ts with the reason.",
    ).toEqual([]);
  });

  it("every allow-list entry still matches something, and says why", () => {
    for (const [selector, reason] of Object.entries(ALLOW)) {
      expect(reason, `${selector} needs a reason`).toMatch(/\w{3,}.*\w{3,}/);
      expect(found.some((f) => f.selector === selector), `${selector} no longer has a px font size: take it off ALLOW`).toBe(true);
    }
  });
});
