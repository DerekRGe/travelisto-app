/**
 * No eyebrow text (decided 2026-12-05): no small, spaced-out, upper-case label above a heading or a list ("MY TRIPS", "EXPLORE").
 * The heading says it, in sentence case; when a group needs no heading, it gets none (and an aria-label when a screen reader needs one).
 *
 * What counts as an eyebrow here, outside comments:
 *   - the `eyebrow` class, or an `eyebrow=` prop (PageHeader had one until 2026-11-28),
 *   - a class list with both `uppercase` and a `tracking-` letter spacing, on one line or spread over several,
 *   - `text-transform: uppercase` in a stylesheet.
 *
 * None anywhere: not in the trip app, the portal, the sign-in pages or the Worker's own pages. The trip app had 52 in 40 files
 * when the rule was made; roadmap R.2 took the last one out on 2026-12-05, and there is no list of exceptions to add to.
 * e2e/routes.spec.ts checks the same thing as the browser draws it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");

const SOURCE = /\.(tsx?|css)$/;
const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

const UPPERCASE = /(^|["'`\s])uppercase(?=["'`\s]|$)/;
const EYEBROW_CLASS = /(^|["'`\s])eyebrow(?=["'`\s]|$)/;
const isEyebrowClasses = (classes: string) => EYEBROW_CLASS.test(classes) || (UPPERCASE.test(classes) && /\btracking-/.test(classes));

/** Where the bracket opened at `open` closes (strings inside it are skipped), or the end of the text. */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      // A template's ${…} is read as part of the string: only the matching quote ends it.
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
    } else if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return text.length - 1;
}

/**
 * Each class list in a file, whole, however many lines it is written over: a `className=` or `class=` value (a string or a
 * `{…}` expression) and a `clsx(…)`, `cn(…)` or `twMerge(…)` call. [start, end] in the text; one inside another is part of the outer one.
 */
function classLists(text: string): [number, number][] {
  const out: [number, number][] = [];
  const start = /\bclass(?:Name)?=(["'{])|\b(?:clsx|cn|twMerge)\(/g;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const at = m.index + m[0].length - 1;
    const quote = m[1] === '"' || m[1] === "'" ? m[1] : null;
    const end = quote ? text.indexOf(quote, at + 1) : closing(text, at);
    if (end < 0) continue;
    out.push([m.index, end]);
    start.lastIndex = end + 1;
  }
  return out;
}

/** How many eyebrows one file's text has. */
export function eyebrowsIn(path: string, text: string): number {
  let n = 0;
  if (path.endsWith(".css")) {
    for (const line of text.split("\n")) if (!isComment(line) && /text-transform\s*:\s*uppercase/.test(line)) n++;
    return n;
  }
  // Comment lines are blanked, not dropped, so a class list keeps its place.
  let code = text
    .split("\n")
    .map((line) => (isComment(line) ? "" : line))
    .join("\n");
  // 1. A class list is judged whole, so `uppercase` on one line and `tracking-` on the next are still one eyebrow.
  for (const [from, to] of classLists(code)) {
    if (isEyebrowClasses(code.slice(from, to + 1))) n++;
    code = code.slice(0, from) + code.slice(from, to + 1).replace(/[^\n]/g, " ") + code.slice(to + 1);
  }
  // 2. What is left, line by line: the PageHeader prop, and class names kept in a constant.
  for (const line of code.split("\n")) {
    if (/\beyebrow=["{]/.test(line)) n++;
    else if (/["'`\s]eyebrow["'`\s]/.test(line.replace(/^[^"'`]*/, ""))) n++;
    else if (UPPERCASE.test(line) && /\btracking-/.test(line)) n++;
  }
  return n;
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (SOURCE.test(name) && !/\.test\.tsx?$/.test(name) && !p.includes(`${join("src", "i18n")}`)) out.push(p);
  }
  return out;
}

function count(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const root of ["src", "worker"])
    for (const p of files(join(APP, root))) {
      const n = eyebrowsIn(p, readFileSync(p, "utf8"));
      if (n) out[relative(APP, p)] = n;
    }
  return out;
}

const HOW =
  'No eyebrow text: drop the small upper-case label (an `eyebrow` class or prop, `uppercase` with `tracking-`, or `text-transform: uppercase`) and let the heading say it in sentence case; a group that needs a name for a screen reader gets an aria-label. There are no exceptions: the app has none anywhere.';

describe("eyebrow text", () => {
  const found = count();

  it("is nowhere in the app", () => {
    expect(
      Object.entries(found).map(([f, n]) => `${f}: ${n}`),
      HOW,
    ).toEqual([]);
  });

  it("reads the app's pages, the portal and the Worker's own pages", () => {
    // A check that reads no files passes for the wrong reason.
    const read = ["src", "worker"].flatMap((root) => files(join(APP, root))).map((p) => relative(APP, p));
    for (const f of ["src/app/Shell.tsx", "src/pages/HubPage.tsx", "src/index.css", "worker/sign-in-pages.ts", "worker/invite-page.ts"]) expect(read).toContain(f);
    expect(read.some((f) => f.startsWith("src/portal/"))).toBe(true);
  });

  it("recognises each form, and not an upper-case letter alone", () => {
    expect(eyebrowsIn("a.tsx", '<p className="eyebrow text-ink-3">x</p>')).toBe(1);
    expect(eyebrowsIn("a.tsx", "<PageHeader eyebrow={t.x} />")).toBe(1);
    expect(eyebrowsIn("a.tsx", '<h3 className="text-xs tracking-wide uppercase">x</h3>')).toBe(1);
    expect(eyebrowsIn("a.css", ".x { text-transform: uppercase; }")).toBe(1);
    expect(eyebrowsIn("a.tsx", '<span className="rounded-full uppercase">A</span>')).toBe(0); // an initial, not a label
    expect(eyebrowsIn("a.tsx", '<span className="first-letter:uppercase tracking-wide">x</span>')).toBe(0);
    expect(eyebrowsIn("a.tsx", " * <PageHeader eyebrow=\"Explore\" />")).toBe(0); // a comment
  });

  it("reads a class list whole, over as many lines as it is written", () => {
    expect(eyebrowsIn("a.tsx", '<h3\n  className={clsx(\n    "text-xs uppercase",\n    wide && "tracking-wide",\n  )}\n>x</h3>')).toBe(1);
    expect(eyebrowsIn("a.tsx", '<h3 className={`text-xs\n  tracking-[0.12em]\n  uppercase`}>x</h3>')).toBe(1);
    expect(eyebrowsIn("a.tsx", 'const head = cn(\n  "tracking-wider",\n  "uppercase",\n);')).toBe(1);
    expect(eyebrowsIn("a.tsx", '<p className="text-xs\n  eyebrow">x</p>')).toBe(1);
    // Two class lists, each with half: neither is an eyebrow.
    expect(eyebrowsIn("a.tsx", '<p className="uppercase">A</p>\n<p className="tracking-wide">b</p>')).toBe(0);
    // One list is one eyebrow, however it is written; two lists are two.
    expect(eyebrowsIn("a.tsx", '<p className="eyebrow">a</p> <p className="eyebrow">b</p>')).toBe(2);
    expect(eyebrowsIn("a.tsx", '<p\n  className={clsx("first-letter:uppercase",\n  "tracking-wide")}\n>x</p>')).toBe(0);
  });
});
