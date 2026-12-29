/**
 * One name per action (roadmap D.8, W-F4): "I booked this" and "Mark as paid" are one key each (`common.act`), in English
 * and Spanish, and no component says either with another key. There were three keys for "I booked this" before.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { esMX } from "./es-MX";

const read = (dir: string) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
/** How many catalogue entries have this value (`key: "…"`), comments left out. */
const count = (text: string, s: string) => text.split(`: ${s}`).length - 1;

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) files(p, out);
    else if (p.endsWith(".tsx") && !p.endsWith(".test.tsx")) out.push(p);
  }
  return out;
}

describe("one name per action", () => {
  it('"I booked this" is one key, in English and Spanish', () => {
    expect(count(read(join(import.meta.dirname, "en")), `"${en.common.act.booked}"`)).toBe(1);
    expect(count(read(join(import.meta.dirname, "es-MX")), `"${esMX.common.act.booked}"`)).toBe(1);
  });

  it("no component names a booking's or a payment's action with another key", () => {
    const src = files(join(import.meta.dirname, "..")).map((p) => readFileSync(p, "utf8")).join("\n");
    expect(src).not.toMatch(/\b(iBookedThis|sheet\.iBooked|toPay\.markPaid)\b/);
  });

  it("the three actions read differently and none is empty", () => {
    for (const lang of [en, esMX]) {
      const a = lang.common.act;
      expect(new Set([a.done, a.booked, a.paid]).size).toBe(3);
    }
  });
});
