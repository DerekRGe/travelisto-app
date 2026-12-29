/**
 * The layout's widths agree with Tailwind's breakpoints whatever the browser's default text size (roadmap D.18a).
 *
 * Tailwind writes its breakpoints in rem (`sm:` is 40rem, `lg:` 64rem), and a media query's rem is the browser's default font
 * size: with a larger default text size, `lg:` starts at a wider window. A width in px does not move with it, so a stylesheet's
 * `@media (min-width: 1024px)` or code's `matchMedia("(min-width: 1024px)")` would say "laptop" while Tailwind still draws the
 * phone layout. This fails on a px width in an `@media` rule in the stylesheets, in a media query string in `src/` code, or in a
 * Tailwind `min-[…px]:` / `max-[…px]:` breakpoint. Write it in rem (px / 16), or use `src/lib/breakpoints.ts` in code.
 * Container queries (`@container`, `@min-[…]:`) measure a box, not the window, and are not checked here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");
const SRC = join(APP, "src");

const PX_WIDTH = /\((?:min-|max-)?(?:width|height)\s*(?::|[<>]=?)\s*\d*\.?\d+px\)|\(\s*\d*\.?\d+px\s*[<>]=?\s*(?:width|height)/;

/** Media queries with a px width or height: in `@media` rules (CSS, over every line the rule's prelude takes), and in quoted strings that read as one (code). */
export function pxMediaQueries(text: string, kind: "css" | "code"): { line: number; query: string }[] {
  const out: { line: number; query: string }[] = [];
  if (kind === "css") {
    for (const m of text.matchAll(/@media[^{;]*/g))
      if (PX_WIDTH.test(m[0])) out.push({ line: text.slice(0, m.index).split("\n").length, query: m[0].replace(/\s+/g, " ").trim() });
    return out;
  }
  text.split("\n").forEach((l, i) => {
    // Any quoted string holding a media feature in px, either way round: "(min-width: 1024px)", "(640px <= width)".
    for (const m of l.matchAll(/(["'`])((?:(?!\1).)*)\1/g)) if (PX_WIDTH.test(m[2])) out.push({ line: i + 1, query: m[2] });
    for (const m of l.matchAll(/(?<![@\w-])(?:min|max)-\[\d*\.?\d+px\]:/g)) out.push({ line: i + 1, query: m[0] });
  });
  return out;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("media queries are in rem, so they agree with Tailwind's breakpoints (roadmap D.18a)", () => {
  it("finds a px width in each form it looks for, and not a rem one or a container query", () => {
    const css = `@media (min-width: 1024px) {}\n@media (max-width: 639px) {}\n@media (width >= 40rem) {}\n@media (min-width: 64rem) {}\n@container (min-width: 720px) {}\n@media (prefers-reduced-motion: reduce) {}\n@media screen and\n  (min-width: 768px) {}\n@media (prefers-color-scheme: dark),\n  (min-width: 48rem) {}`;
    expect(pxMediaQueries(css, "css").map((f) => f.line)).toEqual([1, 2, 7]);
    const code = `useMedia("(min-width: 1024px)");\nmatchMedia('(width < 640px)');\nuseMedia(LG_UP);\nconst a = "(min-width: 64rem)";\n<p className="min-[380px]:inline @min-[720px]:block max-[20rem]:hidden" />\nconst w = "width: 40px";\nmatchMedia("(640px <= width)");\nmatchMedia("(40rem <= width)");`;
    expect(pxMediaQueries(code, "code").map((f) => f.line)).toEqual([1, 2, 5, 7]);
  });

  it("src/ has none", () => {
    const bad = files(SRC).flatMap((p) =>
      pxMediaQueries(readFileSync(p, "utf8"), p.endsWith(".css") ? "css" : "code").map((f) => `${relative(APP, p)}:${f.line} ${f.query}`),
    );
    expect(
      bad,
      "A media query in px does not move with the browser's default text size, so it disagrees with Tailwind's rem breakpoints. Write the width in rem (640px is 40rem, 1024px 64rem, 1440px 90rem), or in code use SM_UP, PHONE or LG_UP from src/lib/breakpoints.ts.",
    ).toEqual([]);
  });
});
