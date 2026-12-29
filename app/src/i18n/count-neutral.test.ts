// A trip has 2, 3 or 5 travelers (or more): no interface string may assume "three". Counted text goes through the
// number-word helpers in ./count; everything else names nobody and no number.
import { describe, expect, it } from "vitest";
import { en } from "./en";
import { esMX } from "./es-MX";
import { groupOfAll, groupOfThem, groupOfYou, numberWord } from "./count";

const WORD = /\b(three|tres)\b/i;
const DIGIT = /(\s|^)3 of\b|\blos 3\b/i;

/** Every string the catalogue can produce; number-taking functions are called with 2, 3 and 5. */
function walk(node: unknown, path: string, out: { path: string; n?: number; text: string }[]) {
  if (typeof node === "string") out.push({ path, text: node });
  else if (typeof node === "function") {
    for (const n of [2, 3, 5]) {
      for (const args of [[n], [n, "x"], [n, "x", "y"]]) {
        try {
          const v = (node as (...a: unknown[]) => unknown)(...args);
          if (typeof v === "string") out.push({ path: `${path}(${args.join(",")})`, n, text: v });
          else walk(v, `${path}(${n})`, out);
        } catch {
          /* takes something other than a number */
        }
      }
    }
  } else if (Array.isArray(node)) node.forEach((v, i) => walk(v, `${path}[${i}]`, out));
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`, out);
}

function offenders(cat: unknown, lang: "en" | "es-MX") {
  const all: { path: string; n?: number; text: string }[] = [];
  walk(cat, lang, all);
  const exempt = lang === "en" ? [groupOfYou(3), groupOfThem(3)] : [groupOfAll(3)];
  return all
    .filter(({ text, n }) => {
      let s = text;
      if (n === 3) for (const e of exempt) s = s.split(e).join("");
      return WORD.test(s) || (n !== 3 && DIGIT.test(s)) || (n === undefined && DIGIT.test(s));
    })
    .map((o) => `${o.path}: ${o.text}`);
}

describe("catalogues assume no particular number of travelers", () => {
  it("English has no standalone three / 3 of", () => expect(offenders(en, "en")).toEqual([]));
  it("Spanish has no standalone tres / los 3", () => expect(offenders(esMX, "es-MX")).toEqual([]));
});

describe("counted group text follows the count", () => {
  const keys = [
    ["needsAll", ["collab", "approval", "needsAll"]],
    ["closesAll", ["collab", "approval", "closesAll"]],
    ["passedAll", ["collab", "approval", "passedAll"]],
  ] as const;
  const found = (cat: unknown, name: string) => {
    const hit = [(cat as { collab: Record<string, unknown> }).collab].flatMap((c) => Object.values(c)).flatMap((v) => (v && typeof v === "object" ? [v as Record<string, unknown>] : [])).find((o) => typeof o[name] === "function");
    return hit![name] as (n: number) => string;
  };
  for (const [name] of keys) {
    for (const [lang, cat] of [["en", en], ["es-MX", esMX]] as const) {
      it(`${lang} ${name} differs for 2, 3 and 5 and names the count`, () => {
        const f = found(cat, name);
        const [two, three, five] = [f(2), f(3), f(5)];
        expect(new Set([two, three, five]).size).toBe(3);
        const w = (n: number) => numberWord(n, lang);
        if (lang === "en") {
          expect(two).toMatch(/both/);
          expect(three).toContain(w(3));
          expect(five).toContain(w(5));
        } else {
          expect(two).toMatch(/los dos/);
          expect(three).toContain(w(3));
          expect(five).toContain(w(5));
        }
      });
    }
  }
});

describe("numberWord", () => {
  it("spells one to ten and falls back to digits", () => {
    expect(numberWord(3, "en")).toBe("three");
    expect(numberWord(3, "es-MX")).toBe("tres");
    expect(numberWord(11, "en")).toBe("11");
  });
});
