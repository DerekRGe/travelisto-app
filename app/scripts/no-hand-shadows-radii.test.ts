/**
 * No hand-made shadows and no one-off corner radii in the interface (roadmap O.16e).
 *
 * `DESIGN.md`: there are two shadows and both are theme variables (The Two Shadows Rule: `--shadow` for cards, `--shadow-lg`
 * for sheets, menus and toasts), and corners come from a short scale (Shapes: 6, 8, 10, 12 and 16px, and fully round). In
 * `app/src` (code that is not a test, and every .css file) this fails on:
 *   - a Tailwind `shadow-[…]` or a stock `shadow-md` and the like: use `shadow-card` or `shadow-float`;
 *   - a `box-shadow` (CSS) or `boxShadow` (code) with a blurred layer that is not `var(--shadow)`, `var(--shadow-lg)` or `none`.
 *     A ring or an edge with no blur (`0 0 0 3px …`, `inset 0 0 0 1px …`) is a border drawn another way, not a shadow, and passes;
 *   - an arbitrary radius in code (`rounded-[…]`, a `borderRadius`): use `rounded-md` (6), `rounded-lg` (8), `rounded-xl` (12),
 *     `rounded-2xl` (16) or `rounded-full`;
 *   - a `border-radius` in a stylesheet with a length outside the scale.
 * A value that truly has to stay is listed in ALLOW with its reason. An entry that no longer matches anything fails too.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");
const SRC = join(APP, "src");

type Kind = "shadow" | "radius";

/** Each entry is `file :: value` (the shadow layers or the radius as written, spaces collapsed) and why it stays. */
const ALLOW: Record<Kind, Record<string, string>> = {
  shadow: {
    "src/index.css :: 0 2px 8px rgb(0 0 0 / 0.25)": "A map pin's lift off the map imagery: the map is a picture that does not follow the look, so the shadow is plain black in both themes.",
    "src/index.css :: 0 0 0 4px color-mix(in oklab, var(--pin, var(--accent)) 30%, transparent), 0 2px 10px rgb(0 0 0 / 0.3)": "The focused map pin: a halo ring and its lift off the map picture.",
    "src/index.css :: 0 0 0 1.5px var(--pin-ring), 0 2px 6px rgb(0 0 0 / 0.2)": "A map pin's ring and lift off the map picture.",
    "src/index.css :: 0 0 0 7px color-mix(in oklab, var(--me) 22%, transparent), 0 1px 4px rgb(0 0 0 / 0.3)": "The 'you are here' dot on the map: a halo and a lift off the map picture.",
  },
  radius: {
    "src/index.css :: 4px": "The keyboard focus outline's corner on inline text, where the 6px scale step would round past the line box.",
    "src/index.css :: 0.3rem": "Inline code in prose, a corner sized to a line of text rather than to a control.",
    "src/index.css :: 0.4rem": "The seal's tile on a family plate: the seal is a drawing of the trip's mark, proportioned like Motif's (14/64 of its size).",
    "src/index.css :: 0.875rem !important": "The map library's popup, whose own stylesheet the rule has to outweigh: a card's 16px less its 2px inset.",
    "src/index.css :: 0.875rem": "A choice card (`.choice`) sits one step inside the 16px card it lives in, so the doubled edge keeps concentric corners.",
    "src/index.css :: 1.25rem 1.25rem 0 0": "Sheets are 20px as built (DESIGN.md Shapes says cards and sheets 16px; to be reconciled by the maintainer).",
    "src/index.css :: 1.25rem": "The sheet on a laptop, 20px as the phone sheet above.",
    "src/index.css :: 1.25rem 0 0 1.25rem": "The side sheet, 20px as the other sheets.",
    "src/portal/portal.css :: 0.875rem": "The portal's view switch: the outer corner of a 10px control plus its 4px padding.",
    "src/portal/portal.css :: 1.5rem": "The portal's trip card, a larger seal-bearing surface than an in-trip card; its own corner.",
  },
};

/** Code files that keep an arbitrary radius, and why. Each entry is `file :: value`. */
const ALLOW_CODE_RADIUS: Record<string, string> = {
  "src/components/Motif.tsx :: borderRadius": "The seal drawn in HTML scales its corner with its size (14/64 of it), like the same drawing in brand-art.ts.",
  "src/components/ui/Segmented.tsx :: rounded-[calc(1.25rem+1px)]": "The switch's track is concentric with its segments: a segment's corner plus the track's padding and edge.",
  "src/components/ui/Segmented.tsx :: rounded-[calc(1.125rem+1px)]": "The small switch's track, concentric with its segments as above.",
  "src/components/ui/Segmented.tsx :: rounded-[1.125rem]": "A segment of the switch: half its 36px height less the track's padding, so it nests in the track.",
  "src/components/ui/Segmented.tsx :: rounded-[1rem]": "A segment of the small switch: half its 32px height, so it nests in the track.",
};

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Splits on a character outside any parentheses. */
function splitTop(text: string, sep: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && sep.test(ch)) {
      if (cur) parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

/** True when a `box-shadow` value is a theme shadow, nothing, or only unblurred rings and edges. */
export function shadowIsAllowed(raw: string): boolean {
  const value = squash(raw.replace(/!important/, ""));
  if (/^(none|inherit|initial|unset|var\(--shadow(-lg|-card|-float)?\))$/.test(value)) return true;
  return splitTop(value, /,/).every((layer) => {
    const lengths = splitTop(layer.replace(/\binset\b/, ""), /\s/).filter((t) => /^-?[\d.]+(px|rem|em)?$/.test(t));
    return lengths.length >= 3 && Number.parseFloat(lengths[2]) === 0;
  });
}

const RADIUS_SCALE = new Set(["0", "6px", "0.375rem", "8px", "0.5rem", "10px", "0.625rem", "12px", "0.75rem", "16px", "1rem", "50%", "999px", "9999px", "inherit"]);
/** True when every length of a `border-radius` value is on the shape scale. */
export function radiusIsAllowed(raw: string): boolean {
  return splitTop(squash(raw.replace(/!important/, "")), /\s/).every((t) => RADIUS_SCALE.has(t) || t === "/");
}

type Found = { kind: Kind | "utility"; file: string; line: number; key: string };

const STOCK_SHADOW = /(?<![\w-])shadow-(?:\[[^\]]*\]|xs|sm|md|lg|xl|2xl|inner)(?![\w"-])/g;
const ARBITRARY_ROUNDED = /(?<![\w-])rounded(?:-[a-z]{1,2})?-\[[^\]]*\]/g;

function scanCode(text: string, file: string): Found[] {
  const out: Found[] = [];
  text.split("\n").forEach((raw, i) => {
    if (isComment(raw)) return;
    const line = raw.replace(/(^|\s)\/\/\s.*$/, "$1");
    for (const m of line.matchAll(STOCK_SHADOW)) out.push({ kind: "utility", file, line: i + 1, key: m[0] });
    for (const m of line.matchAll(ARBITRARY_ROUNDED)) out.push({ kind: "radius", file, line: i + 1, key: `${file} :: ${m[0].replace(/^rounded-[a-z]{1,2}-/, "rounded-")}` });
    if (/\bborderRadius\s*:/.test(line)) out.push({ kind: "radius", file, line: i + 1, key: `${file} :: borderRadius` });
    const bs = line.match(/\bboxShadow\s*:\s*[^`"']*?([`"'])(.*?)\1/);
    if (bs && !shadowIsAllowed(bs[2])) out.push({ kind: "shadow", file, line: i + 1, key: `${file} :: ${squash(bs[2])}` });
    else if (/\bboxShadow\s*:/.test(line) && !bs) out.push({ kind: "shadow", file, line: i + 1, key: `${file} :: boxShadow (not a string)` });
  });
  return out;
}

function scanCss(text: string, file: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(/(?<![-\w])(box-shadow|border-radius)\s*:\s*([^;}]+)[;}]/g)) {
    const line = text.slice(0, m.index).split("\n").length;
    const value = squash(m[2]);
    if (m[1] === "box-shadow" && !shadowIsAllowed(value)) out.push({ kind: "shadow", file, line, key: `${file} :: ${value}` });
    if (m[1] === "border-radius" && !radiusIsAllowed(value)) out.push({ kind: "radius", file, line, key: `${file} :: ${value}` });
  }
  return out;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : files(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

const found = files(SRC).flatMap((path) => {
  const file = relative(APP, path);
  const text = readFileSync(path, "utf8");
  return path.endsWith(".css") ? scanCss(text, file) : scanCode(text, file);
});

const HOW =
  "Shadows: there are two, `--shadow` (cards) and `--shadow-lg` (sheets, menus, toasts); use `shadow-card` / `shadow-float` in a class list or `var(--shadow)` in CSS. A ring with no blur (`0 0 0 2px …`) is fine. Radii: use the scale 6, 8, 10, 12, 16px or fully round (`rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-full`). Only if it truly must stay, add `file :: value` with the reason to ALLOW in scripts/no-hand-shadows-radii.test.ts.";

describe("no hand-made shadows or one-off radii in app/src (DESIGN.md: The Two Shadows Rule, Shapes)", () => {
  it("finds each kind it looks for", () => {
    expect(scanCode(`<div className="shadow-[0_2px_4px_#000] shadow-md rounded-[7px]" style={{ boxShadow: "0 4px 12px rgb(0 0 0 / .2)", borderRadius: 7 }} />`, "x.tsx").map((f) => f.kind)).toEqual(["utility", "utility", "radius", "radius", "shadow"]);
    expect(scanCss(`.a { box-shadow: 0 4px 12px rgb(0 0 0 / 0.2); border-radius: 7px; }`, "x.css").map((f) => f.kind)).toEqual(["shadow", "radius"]);
    expect(scanCss(`.a { box-shadow:\n    0 1px 2px var(--x),\n    0 0 0 2px red;\n}`, "x.css")).toHaveLength(1);
  });

  it("leaves alone a theme shadow, none, a ring, an inset edge and a scale radius", () => {
    expect(scanCss(`.a { box-shadow: var(--shadow); } .b { box-shadow: var(--shadow-lg) !important; } .c { box-shadow: none; } .d { box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 45%, transparent); } .e { box-shadow: inset 0 0 0 1px var(--ink), inset 4px 0 0 var(--ink); } .f { border-radius: 1rem 1rem 0 0; border-radius: 999px; border-radius: 50%; border-radius: inherit; }`, "x.css")).toEqual([]);
    expect(scanCode(`<div className="shadow-card shadow-float rounded-lg rounded-full" style={{ boxShadow: \`0 0 0 1.5px var(--card), 0 0 0 3px \${ink}\` }} />`, "x.tsx")).toEqual([]);
  });

  it("app/src has none outside the allow-list", () => {
    const bad = found.filter((f) => f.kind === "utility" || !(f.kind === "shadow" ? ALLOW.shadow[f.key] : (ALLOW.radius[f.key] ?? ALLOW_CODE_RADIUS[f.key])));
    expect(bad.map((f) => `${f.file}:${f.line} ${f.key.replace(`${f.file} :: `, "")}`), HOW).toEqual([]);
  });

  it("every allow-list entry still matches something, and says why", () => {
    const entries = [...Object.entries(ALLOW.shadow), ...Object.entries(ALLOW.radius), ...Object.entries(ALLOW_CODE_RADIUS)];
    for (const [key, reason] of entries) {
      expect(reason, `${key}: needs a reason`).toMatch(/\w{3,}.*\w{3,}/);
      expect(found.some((f) => f.key === key), `${key} no longer exists in app/src: take it off ALLOW`).toBe(true);
    }
  });
});
