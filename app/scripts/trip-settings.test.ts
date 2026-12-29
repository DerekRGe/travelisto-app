import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tripSettings } from "../src/shared/trip-settings";

// The trip's dates live in its settings (trip.json, src/shared/trip-settings.ts). These tests catch copies elsewhere in the app that would
// go stale when the schedule changes (docs/date-consistency.md).

const ROOT = path.resolve(import.meta.dirname, "..");
/** An ISO date in one of the trip window's months ("2027-02-07"): those belong in the trip's settings only. */
const TRIP_MONTH_DATE = new RegExp(`(?:${[...new Set([tripSettings().dates.windowStart, tripSettings().dates.windowEnd].map((d) => d.slice(0, 7)))].join("|")})-\\d{2}`);
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
/** Code lines only: comments (which hold examples like "8 Nov – 11 Nov") are skipped. */
const codeLines = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .map((text, i) => ({ text: text.replace(/\s\/\/\s.*$/, ""), line: i + 1 }))
    .filter(({ text }) => !/^\s*(\/\/|\*|\/\*)/.test(text));
const rel = (f: string) => path.relative(ROOT, f);

describe("trip dates in the app", () => {
  it("are written only in the trip's settings", () => {
    const found: string[] = [];
    for (const f of [...files(path.join(ROOT, "src")), ...files(path.join(ROOT, "worker"))]) {
      if (/\.test\.tsx?$|trip-settings\.ts$|test-harness\.ts$|[/\\]test[/\\]/.test(f)) continue;
      for (const { text, line } of codeLines(f)) if (TRIP_MONTH_DATE.test(text)) found.push(`${rel(f)}:${line}: ${text.trim()}`);
    }
    expect(found, "read tripSettings().dates from @/shared/trip-settings instead").toEqual([]);
  });

  it("match the trip's settings wherever the interface text names a range", () => {
    const day = (iso: string) => Number(iso.slice(8));
    const allowed = new Set([
      `${day(tripSettings().dates.start)}-${day(tripSettings().dates.end)}`, // the trip
      `${day(tripSettings().dates.windowStart)}-${day(tripSettings().dates.windowEnd)}`, // the allowed window
      `${day(tripSettings().dates.windowStart)}-${day(tripSettings().dates.end)}`, // ideas can be dated from the window start to the last day
    ]);
    const M = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic)";
    const range = new RegExp(
      `(\\d{1,2})\\s?[–-]\\s?(\\d{1,2})(?:\\sde)?\\s${M}|del (\\d+) al (\\d+) de ${M}|entre el (\\d+) y el (\\d+) de ${M}|between (\\d+) and (\\d+) ${M}`,
      "gi",
    );
    const wrong: string[] = [];
    for (const f of files(path.join(ROOT, "src", "i18n")))
      for (const { text, line } of codeLines(f))
        for (const m of text.matchAll(range)) {
          const [a, b] = m.slice(1).filter(Boolean);
          if (!allowed.has(`${Number(a)}-${Number(b)}`)) wrong.push(`${rel(f)}:${line}: "${m[0]}"`);
        }
    expect(wrong, `compute these from the trip's settings (src/i18n/tripDates.ts) instead`).toEqual([]);
  });
});

describe("the traveler roster in the app", () => {
  it("is not written in code: it is the server's roster (src/lib/roster.ts)", () => {
    const list = /["']Alex["']\s*,\s*["']Blair["']\s*,\s*["']Casey["']/;
    const found: string[] = [];
    for (const f of [...files(path.join(ROOT, "src")), ...files(path.join(ROOT, "worker")), ...files(path.join(ROOT, "scripts"))]) {
      if (/\.test\.tsx?$|trip-settings\.ts$|test-harness\.ts$|[/\\]test[/\\]/.test(f)) continue;
      for (const { text, line } of codeLines(f)) {
        if (list.test(text) || /\b(TRAVELERS|PARTY_SIZE)\s*=\s*\d/.test(text)) found.push(`${rel(f)}:${line}: ${text.trim()}`);
      }
    }
    expect(found, "who is on the trip comes from the roster (rosterNames() in @/lib/roster), never a list in code").toEqual([]);
  });
});
