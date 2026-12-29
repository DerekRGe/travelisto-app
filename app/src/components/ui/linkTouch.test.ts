/**
 * A text link drawn as a link (underlined) has a 44px touch area (roadmap D.15 follow-up, audit T1). A row's link is about 20px
 * high; `.hit` (src/index.css) adds an invisible 44px area around it without moving anything. The check reads the components'
 * source: a <Link> or <a> whose own class list underlines it must also carry `hit`, a `min-h-11`/`min-h-12` of its own, or be a
 * button (`btn`).
 *
 * To fix a failure: add `hit` to the link's className.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "..");

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (p.endsWith(".tsx") && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

/** A link tag with a plain string className that underlines. */
const LINK_TAG = /<(?:Link|a|NavLink)\b[^>]*?\bclassName="([^"]*\bunderline\b[^"]*)"/g;
const HAS_AREA = /\bhit\b|\bmin-h-1[12]\b|\bbtn\b/;

describe("underlined links have a 44px touch area (audit T1)", () => {
  it("every underlined <Link> or <a> carries hit or its own min-h-11", () => {
    const bad: string[] = [];
    let seen = 0;
    for (const path of files(SRC)) {
      const src = readFileSync(path, "utf8");
      for (const m of src.matchAll(LINK_TAG)) {
        seen++;
        if (!HAS_AREA.test(m[1])) bad.push(`${relative(SRC, path)}:${src.slice(0, m.index).split("\n").length}: "${m[1]}"`);
      }
    }
    expect(seen, "the scan should find underlined links").toBeGreaterThan(10);
    expect(bad, "Add `hit` to the link's className (src/index.css gives it an invisible 44px touch area)").toEqual([]);
  });
});
