import { describe, expect, it } from "vitest";
import { DEFAULT_TRIP_LANGUAGES, isLang, LANGS, nativeName, parseTripLanguages } from "./languages";

describe("the languages registry", () => {
  it("gives every language a native name", () => {
    for (const l of LANGS) expect(nativeName(l).length).toBeGreaterThan(0);
    expect(nativeName("es-MX")).toBe("Español (México)");
  });

  it("refuses a language that has no catalogue", () => {
    expect(isLang("fr")).toBe(false);
    expect(isLang("es-MX")).toBe(true);
    expect(parseTripLanguages(["en", "fr"]).ok).toBe(false);
    expect(parseTripLanguages([]).ok).toBe(false);
    expect(parseTripLanguages(["en", "en"]).ok).toBe(false);
    expect(parseTripLanguages(["en", "es-MX"])).toEqual({ ok: true, languages: ["en", "es-MX"] });
  });

  // OPEN QUESTION (docs/open-questions.md, "Has a native speaker read the Spanish text..."): until the owner of the project answers it, a new trip keeps
  // the languages its setup chooses, starting from English only. When the Spanish is read, change DEFAULT_TRIP_LANGUAGES in
  // src/shared/languages.ts to ["en", "es-MX"] and this expectation with it. That is the whole change.
  it("pins today's default for a new trip (English only until the Spanish is read)", () => {
    expect(DEFAULT_TRIP_LANGUAGES).toEqual(["en"]);
  });
});
