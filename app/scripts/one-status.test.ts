/**
 * One status part (roadmap D.8, W-F17): every list tells an item's state with `ItemState` (src/components/ItemState.tsx), a
 * small mark and a word in a role colour, the same size everywhere. The large seal (`StatusBadge`, `Seal`) is only the
 * header of an item's own sheet or page, and the old countdown colours (`TONE_TEXT`) are gone.
 *
 * To fix a failure: in a list, render <ItemState state={itemState(item.status, booked)} /> (or a booking's state from
 * lib/left-words.ts) instead. If the file really is an item's own header, add it to HEADERS with the reason.
 * The part's own rules (every state has words, a role and a mark; lateness is never the accent) are in
 * src/components/ItemState.test.tsx.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");

/** The files that may draw the large seal: each is the header of one item's own sheet or page, not a list. */
const HEADERS: Record<string, string> = {
  "components/StatusBadge.tsx": "the seal itself",
  "components/ItemSheet.tsx": "an item's own sheet: its header",
  "pages/DestinationPage.tsx": "a destination's own page: its header (its rows use ItemState)",
  "pages/DayPage.tsx": "a day's own page: its header",
  "components/collab/ApprovalCard.tsx": "a proposal's result stamp, not an item's state",
};

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p)) out.push(p);
  }
  return out;
}

describe("one status part in every list", () => {
  const all = files(SRC).map((p) => ({ file: relative(SRC, p), src: readFileSync(p, "utf8") }));

  it("only an item's own header imports the large seal (StatusBadge, Seal, DayStatusBadge)", () => {
    const bad = all.filter((f) => /from\s+["'][^"']*\/StatusBadge["']/.test(f.src) && !HEADERS[f.file]).map((f) => f.file);
    expect(bad, "These lists draw a state with the seal: use <ItemState /> (src/components/ItemState.tsx)").toEqual([]);
  });

  it("nothing uses the old countdown colours (TONE_TEXT) or countdownFor", () => {
    const bad = all.filter((f) => /\bTONE_TEXT\b|\bcountdownFor\b/.test(f.src)).map((f) => f.file);
    expect(bad, "Say the date to act on in words (lib/left-words.ts actWords) with <ItemState />, never a coloured countdown").toEqual([]);
  });
});
