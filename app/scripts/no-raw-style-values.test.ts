/**
 * No raw colours and no one-off font sizes in the interface's code (roadmap D.15, findings T9 and T11 of the design review).
 *
 * `DESIGN.md`: code names a colour role, never a hue (The Roles Rule), and there are seven font sizes and no others (The Seven
 * Sizes Rule). In `app/src` (every .ts and .tsx file that is not a test), this fails on:
 *   - a hex colour (`#b8231a`, `bg-[#17151a]`): use a role utility (`bg-card`, `text-ink-2`, `border-line`, `text-accent`), or,
 *     for a colour that means the same in every trip, a fixed variable in `src/index.css` with a dark value beside it;
 *   - an arbitrary font size (`text-[11px]`, `text-[0.85em]`, `text-[length:…]`, a `fontSize` or `font-size` written in code): use one
 *     of the seven (`text-xs` 12, `text-meta` 13, `text-sm` 14, `text-copy` 15, `text-lead` 17, `text-display` 28, `text-hero` 40),
 *     or a Tailwind step between them for a heading (`text-lg`, `text-xl` …).
 * A value that truly has to stay is listed in ALLOW with its reason. An entry that no longer matches anything fails too, so the
 * list only ever shrinks.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "..");
const SRC = join(APP, "src");

type Kind = "hex" | "font-size";

/** Files allowed to keep a kind of raw value, and why. Keep it short; each entry is a decision. */
const ALLOW: Record<string, Partial<Record<Kind, string>>> = {
  "src/shared/theme-presets.ts": { hex: "The gallery looks and the neutral and portal looks are data: their colour values are what a look is." },
  "src/shared/theme.ts": { hex: "The engine that derives every role from a look: black and white for its contrast arithmetic, and the type tones' default values." },
  "src/shared/theme-art.ts": { hex: "A look's own backdrop tile is a one-colour mask, like the files in public/motifs: black where the lines are; the stylesheet tints it." },
  "src/shared/theme-edit.ts": { hex: "The look editor's contrast arithmetic: black and white as the two ends it measures against." },
  "src/portal/TripCard.tsx": { hex: "The fallback for a trip card whose colours fail the hex check: the neutral look's own values, drawn into an SVG mark as hex." },
  "src/shared/brand-art.ts": { "font-size": "The seal's letters in an SVG drawn on a 64-unit grid (the icon and the mark): user units, scaled with the drawing, not interface text." },
  "src/components/Motif.tsx": { "font-size": "The same seal drawing as brand-art.ts, in React: SVG user units on the 64-unit grid." },
  "src/components/DayPostmark.tsx": { "font-size": "The letters inside a drawn postmark: SVG user units, scaled with the drawing (and smaller for a longer place name), not interface text." },
  "src/components/Avatar.tsx": { "font-size": "The initial is sized to its circle (about half its width, never under 12px), so an avatar of any size reads the same." },
  "src/lib/dev-prefs.ts": { "font-size": "The local preview's text-size setting (roadmap O.3): it sets the root size as a percentage, the way a reader's browser or phone text setting does, so the app's rem sizes follow. Never on a deployed app." },
  "src/components/map/touch.ts": { "font-size": "The number in a route map's 24px disc: 12px like the Map page's pins (.map-pin), because the disc is a fixed drawing the label placement measures in px (roadmap D.18)." },
  "src/components/DirectionsSheet.tsx": { "font-size": "\"Show the driver\": the place's name and address fill the screen, sized by its shorter side, to be read from a driver's seat." },
};

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);
/** A trailing `// …` comment (after code), not the `//` of a URL. */
const withoutTrailingComment = (line: string) => line.replace(/(^|\s)\/\/\s.*$/, "$1");

/** A hex colour, but not an in-page link (`href="#add"`, `to="#main"`). */
const HEX = /(?<![\w&/-]|(?:href|to)=["'`])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FONT_SIZE = [
  /\btext-\[(?:length:[^\]]+|[\d.][^\]]*)\]/g, // text-[11px], text-[0.85em], text-[length:min(…)]
  /\bfontSize\s*[:=]/g, // style={{ fontSize: … }}, <text fontSize={…}>
  /\bfont-size\s*[:=]/g, // a font-size written into a string of CSS or SVG
];

function rawValuesIn(text: string): { kind: Kind; line: number; value: string }[] {
  const out: { kind: Kind; line: number; value: string }[] = [];
  text.split("\n").forEach((raw, i) => {
    if (isComment(raw)) return;
    const line = withoutTrailingComment(raw);
    for (const m of line.matchAll(HEX)) out.push({ kind: "hex", line: i + 1, value: m[0] });
    for (const re of FONT_SIZE) for (const m of line.matchAll(re)) out.push({ kind: "font-size", line: i + 1, value: m[0] });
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
  return rawValuesIn(readFileSync(path, "utf8")).map((f) => ({ file, ...f }));
});

describe("no raw colours or one-off font sizes in app/src (DESIGN.md: The Roles Rule, The Seven Sizes Rule)", () => {
  it("finds each kind it looks for", () => {
    expect(rawValuesIn(`<span className="bg-[#17151a] text-[11px]" style={{ background: "#b8231a", fontSize: 10 }} />`).map((f) => f.kind)).toEqual(["hex", "hex", "font-size", "font-size"]);
    expect(rawValuesIn(`const s = "font-size: 12px";\n<p className="text-[length:min(8vw,3rem)]" />`).map((f) => f.kind)).toEqual(["font-size", "font-size"]);
  });

  it("leaves alone what is not a raw value: a link to an anchor, a colour variable, a comment", () => {
    expect(rawValuesIn(`<a href="#main" /><a href="#add" className="text-(--wx-icon) text-[--x]" />\n// #ffffff in a comment\nconst c = "var(--accent)"; // #000`)).toEqual([]);
  });

  it("app/src has none outside the allow-list", () => {
    const bad = found.filter((f) => !ALLOW[f.file]?.[f.kind]).map((f) => `${f.file}:${f.line} ${f.kind} ${f.value}`);
    expect(
      bad,
      "A raw value in the interface's code. A colour: use a role utility (bg-card, text-ink-2, border-line, text-accent …) or a fixed variable in src/index.css with a dark value. A font size: use one of the seven (text-xs, text-meta, text-sm, text-copy, text-lead, text-display, text-hero). Only if it truly must stay, add the file to ALLOW in scripts/no-raw-style-values.test.ts with the reason.",
    ).toEqual([]);
  });

  it("no tick box or radio sets its own colour: the base layer draws every one in ink (DESIGN.md, roadmap D.14)", () => {
    const own = sources(SRC).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (/(?<![-\w])accent-(?:accent|positive|highlight|ink|paper|card|\[)/.test(line) && !isComment(line) ? [`${relative(APP, path)}:${i + 1}`] : [])),
    );
    expect(own, "Take the accent-… class off: `input[type=checkbox], input[type=radio]` in src/index.css gives every one the ink colour").toEqual([]);
  });

  it("every allow-list entry still matches something, and says why", () => {
    for (const [file, kinds] of Object.entries(ALLOW)) {
      expect(Object.entries(kinds)).not.toHaveLength(0);
      for (const [kind, reason] of Object.entries(kinds)) {
        expect(reason, `${file}: ${kind} needs a reason`).toMatch(/\w{3,}.*\w{3,}/);
        expect(found.some((f) => f.file === file && f.kind === kind), `${file} no longer has a raw ${kind}: take it off ALLOW`).toBe(true);
      }
    }
  });
});
