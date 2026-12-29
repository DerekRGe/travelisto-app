/**
 * No arbitrary spacing lengths in the interface's class lists (roadmap O.16e).
 *
 * `DESIGN.md` Layout, Rhythm: spacing is Tailwind's 4px scale. In `app/src` (every .ts and .tsx file that is not a test) this
 * fails on a padding, margin, gap, `space-x/y` or position utility (`inset`, `top`, `left` …, side variants and a leading minus
 * too) whose value is a plain px, rem or em length: `px-[8px]`, `gap-[0.3rem]`, `-left-[1.6rem]`. Use the step instead
 * (`px-2`, `gap-1.5`; any multiple of 0.25rem has one, `pl-5.5` is 1.375rem).
 * A composition (`calc(…)`, `var(…)`, `env(…)`, `min(…)`, `max(…)`) or a percentage is not a plain length and passes: it can
 * not be spelled on the scale. A length with no step (a hairline offset that lines a dot up with a rule) is listed in ALLOW with
 * its reason, as `file :: class`. An entry that no longer matches anything fails too.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");
const SRC = join(APP, "src");

/** `file :: class` and why it stays. */
const ALLOW: Record<string, string> = {
  "src/pages/MapPage.tsx :: top-[112px]": "The Locate button sits under MapLibre's zoom buttons, which are drawn in px whatever the text size: a rem step would move it onto them at a small root font size.",
  "src/components/VoteButtons.tsx :: -ml-[3px]": "Avatars overlap by a sixth of their 18px width, a drawing detail that is not a step of the scale.",
  "src/components/map/PinCard.tsx :: mt-[5px]": "Lines the colour dot up with the first line of the title's text: an optical offset, not rhythm.",
  "src/pages/DecisionsPage.tsx :: -left-[1.6rem]": "Centres the timeline dot on the 1px rule beside the list (the list's own indent less half the dot), one value per breakpoint.",
  "src/pages/DecisionsPage.tsx :: -left-[1.85rem]": "The same dot at the wider indent from 640px.",
  "src/pages/ItineraryPage.tsx :: -left-[1.4rem]": "Centres the day's timeline dot on the rule beside the list, one value per breakpoint.",
  "src/pages/ItineraryPage.tsx :: -left-[1.65rem]": "The same dot at the wider indent from 640px.",
  "src/app/Shell.tsx :: gap-[4px]": "The phone tab bar's gaps stay in px: in rem they double with a reader's 200% text and push the last tab off a 320px screen (#149).",
  "src/app/Shell.tsx :: px-[8px]": "The phone tab bar's side padding, in px for the same reason (#149).",
  "src/app/Shell.tsx :: px-[4px]": "Each tab's side padding, in px for the same reason (#149).",
};

const PROPS = "p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end";
const ARBITRARY = new RegExp(`(?<![\\w-])-?(?:${PROPS})-\\[\\s*-?[\\d.]+(?:px|rem|em)\\s*\\]`, "g");

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

export function arbitrarySpacingIn(text: string): { line: number; cls: string }[] {
  const out: { line: number; cls: string }[] = [];
  text.split("\n").forEach((raw, i) => {
    if (isComment(raw)) return;
    for (const m of raw.replace(/(^|\s)\/\/\s.*$/, "$1").matchAll(ARBITRARY)) out.push({ line: i + 1, cls: m[0] });
  });
  return out;
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

const found = sources(SRC).flatMap((path) => {
  const file = relative(APP, path);
  return arbitrarySpacingIn(readFileSync(path, "utf8")).map((f) => ({ file, key: `${file} :: ${f.cls}`, line: f.line }));
});

describe("no arbitrary spacing lengths in app/src (DESIGN.md: Layout, Rhythm)", () => {
  it("finds each kind it looks for", () => {
    expect(arbitrarySpacingIn(`<div className="px-[8px] sm:gap-[0.3rem] -left-[1.6rem] space-y-[2px] inset-x-[10px] mt-[5px]" />`).map((f) => f.cls)).toEqual(["px-[8px]", "gap-[0.3rem]", "-left-[1.6rem]", "space-y-[2px]", "inset-x-[10px]", "mt-[5px]"]);
  });

  it("leaves alone a step, a composition, a percentage, other properties and a comment", () => {
    expect(arbitrarySpacingIn(`<div className="px-2 gap-1.5 pb-[calc(var(--tabbar-h)+32px)] top-[var(--x,0px)] pt-[env(safe-area-inset-top)] -right-[12%] min-w-[44px] size-[36px] max-sm:pl-0 @max-[17rem]:pl-0" />\n// px-[8px] in a comment`)).toEqual([]);
  });

  it("app/src has none outside the allow-list", () => {
    const bad = found.filter((f) => !ALLOW[f.key]).map((f) => `${f.file}:${f.line} ${f.key.replace(`${f.file} :: `, "")}`);
    expect(
      bad,
      "An arbitrary spacing length. Use the 4px scale: any multiple of 0.25rem has a step (8px is 2, 12px is 3, 1.375rem is 5.5, 0.125rem is 0.5). A composition with calc(), var(), env(), min() or max() is fine. Only if no step is right, add `file :: class` with the reason to ALLOW in scripts/no-arbitrary-spacing.test.ts.",
    ).toEqual([]);
  });

  it("every allow-list entry still matches something, and says why", () => {
    for (const [key, reason] of Object.entries(ALLOW)) {
      expect(reason, `${key}: needs a reason`).toMatch(/\w{3,}.*\w{3,}/);
      expect(found.some((f) => f.key === key), `${key} no longer exists in app/src: take it off ALLOW`).toBe(true);
    }
  });
});
