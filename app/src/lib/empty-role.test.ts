import { describe, expect, it } from "vitest";
import { en } from "@/i18n/en";
import { esMX } from "@/i18n/es-MX";
import { emptyRole, type EmptyByRole } from "./empty-role";

const traveler = { me: { admin: false }, isFamily: false, isTraveler: true, readOnly: false } as Parameters<typeof emptyRole>[0];

describe("which role an empty page speaks to", () => {
  it("an owner is a trip administrator who can write", () => {
    expect(emptyRole({ ...traveler, me: { admin: true } } as Parameters<typeof emptyRole>[0])).toBe("owner");
  });
  it("a traveler is anyone else who can write", () => {
    expect(emptyRole(traveler)).toBe("traveler");
  });
  it("a follower, someone viewing as family, and a traveler on a read-only trip are followers: nothing offered would be accepted", () => {
    expect(emptyRole({ me: null, isFamily: true, isTraveler: false, readOnly: true })).toBe("follower");
    expect(emptyRole({ ...traveler, readOnly: true })).toBe("follower");
    expect(emptyRole({ ...traveler, isFamily: true })).toBe("follower");
  });
});

/** Every page's three versions, in both languages. */
const PAGES: [string, EmptyByRole][] = [
  ["days", en.empty.days],
  ["map", en.empty.map],
  ["journal", en.empty.journal],
  ["keepsake", en.empty.keepsake],
  ["ideas", en.empty.ideas],
  ["decisions", en.empty.decisions],
];

describe("what every empty page says", () => {
  for (const [lang, c] of [["en", en], ["es-MX", esMX]] as const) {
    const pages = PAGES.map(([name]) => [name, (c.empty as unknown as Record<string, EmptyByRole>)[name]] as const);
    for (const [name, words] of pages) {
      it(`${lang} ${name}: three versions that say what will appear, and a follower is never offered a step`, () => {
        for (const role of ["owner", "traveler", "follower"] as const) {
          expect(words[role].title.length).toBeGreaterThan(0);
          expect(words[role].body?.length ?? 0).toBeGreaterThan(0);
        }
        expect(words.follower.step).toBeUndefined();
      });
    }
  }
  it("uses plain words: no layers, ballots or voting", () => {
    const all = JSON.stringify(en.empty) + JSON.stringify(esMX.empty);
    expect(all).not.toMatch(/layer|ballot|\bvot(e|es|ing|ar)\b|roadmap|capas/i);
  });
});
