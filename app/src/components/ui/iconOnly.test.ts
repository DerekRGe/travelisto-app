/**
 * Every icon-only button or link is one of the short named set in iconOnly.ts, with an accessible name and a tooltip
 * (roadmap D.11, W-F19). The check reads the components' source: a <button>, <Link> or <a> whose content, once its icons
 * and screen-reader-only or phone-hidden words are taken away, has no text left is icon-only.
 *
 * To fix a failure: give the control its word (a <span> with the text, shown at every width), or, if it is one of the
 * set's kinds, add {...iconOnly("<name>")}, aria-label and title.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_ONLY, iconOnly } from "./iconOnly";

const SRC = join(__dirname, "..", "..");

/**
 * Files with icon-only controls that are not yet in the set. Empty since roadmap D.15 cleared the last of phase D's (2026-12-06):
 * a new icon-only control gets its word or joins the set, never this list.
 */
const PENDING: Record<string, string> = {};

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (p.endsWith(".tsx") && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

// One JSX attribute value: "…", '…' or {…} (two levels of braces inside).
const ATTRS = String.raw`(?:[^>"'{]|"[^"]*"|'[^']*'|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*`;
const PAIRED = new RegExp(String.raw`<(button|Link|a)\b(${ATTRS})>([\s\S]*?)</\1>`, "g");
const SELF = new RegExp(String.raw`<(button|Link|a)\b(${ATTRS})/>`, "g");
/** An icon: a self-closing component drawn at a `size` or hidden from screen readers (a lucide icon, an icon tile). */
const ICON = new RegExp(String.raw`<[A-Z][\w.]*\b(?=${ATTRS}\b(?:size=|aria-hidden))${ATTRS}/>`, "g");
/** Comments, blanked out line for line so the line numbers stay right. */
const uncomment = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/^\s*\/\/.*$/gm, (c) => " ".repeat(c.length));
/** Words a person cannot see: screen-reader only, or hidden on a phone ("hidden sm:inline"). */
const UNSEEN = /<span\b[^>]*className=(?:"(?:[^"]*\s)?(?:sr-only|hidden)(?:\s[^"]*)?"|\{[^}]*(?:\bsr-only\b|"hidden\b)[^}]*\})[^>]*>[\s\S]*?<\/span>/g;

/** `{...iconOnly("close")}`: the control's name in the set. */
const MARK = /\{\.\.\.iconOnly\("([^"]+)"\)\}/;

interface Found {
  file: string;
  line: number;
  attrs: string;
}

function scan(): Found[] {
  const out: Found[] = [];
  for (const path of files(SRC)) {
    const src = uncomment(readFileSync(path, "utf8"));
    const file = relative(SRC, path);
    const at = (i: number) => src.slice(0, i).split("\n").length;
    for (const m of src.matchAll(PAIRED)) {
      const seen = m[3].replace(/\{\s*\}/g, "").replace(UNSEEN, "").replace(ICON, "").trim();
      if (seen === "") out.push({ file, line: at(m.index!), attrs: m[2] });
    }
    for (const m of src.matchAll(SELF)) out.push({ file, line: at(m.index!), attrs: m[2] });
  }
  return out;
}

describe("icon-only buttons (roadmap D.11, W-F19)", () => {
  const found = scan();

  it("finds the ones it should (the check itself works)", () => {
    // The map's previous-day button is icon-only by design; if the scan stops finding it, the scan is broken.
    expect(found.some((f) => f.file === "pages/MapPage.tsx" && f.attrs.match(MARK)?.[1] === "previous")).toBe(true);
  });

  it("the helper writes the attribute it is named for", () => {
    expect(iconOnly("close")).toEqual({ "data-icon-only": "close" });
  });

  it("each is one of the named set, with an accessible name and a tooltip", () => {
    const bad = found
      .filter((f) => !PENDING[f.file])
      .flatMap((f) => {
        const name = f.attrs.match(MARK)?.[1];
        const why = [
          !name ? "no {...iconOnly(…)}" : !(name in ICON_ONLY) ? `"${name}" is not in ICON_ONLY` : "",
          /\baria-label=/.test(f.attrs) ? "" : "no aria-label",
          /\btitle=/.test(f.attrs) ? "" : "no title",
        ].filter(Boolean);
        return why.length ? [`${f.file}:${f.line}: ${why.join(", ")}`] : [];
      });
    expect(bad, "Give the control its word, or (one of ICON_ONLY's kinds) {...iconOnly(…)}, aria-label and title").toEqual([]);
  });

  it("a switch's options (Segmented) show their words: none is screen-reader-only text", () => {
    // BookingsPage's List / Calendar switch drew two icons with the words hidden; a control built from options is not a <button> in
    // the source, so the scan above cannot see it. An option whose label is only sr-only text is icon-only without a name in the set.
    const SR_LABEL = /\blabel:\s*<span\s+className="sr-only"/;
    const bad = files(SRC).flatMap((path) => {
      const src = uncomment(readFileSync(path, "utf8"));
      return src.split("\n").flatMap((l, i) => (SR_LABEL.test(l) ? [`${relative(SRC, path)}:${i + 1}`] : []));
    });
    expect(bad, "Give the option its word (label: t.…), shown at every width, as the explore pages' List / Map switch does").toEqual([]);
  });

  it("the pending list only names files that still have something to fix", () => {
    const fixed = Object.keys(PENDING).filter((file) => !found.some((f) => f.file === file && !MARK.test(f.attrs)));
    expect(fixed, "These files have no unnamed icon-only control left: take them out of PENDING").toEqual([]);
  });
});
