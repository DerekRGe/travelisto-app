/** The Spanish family file: the same steps as scripts/translate-content.ts, with `es` as the model's answers. */
import { describe, expect, it } from "vitest";
import { familyJson } from "../src/shared/family-plan";
import type { ContentBundle } from "../src/shared/schema";
import { applyTranslations, collect } from "./i18n/segments";

const SALT = "test";
const bundle = () =>
  ({
    generatedAt: "t",
    trip: { start: "a", end: "b", travelers: ["Alex"], overviewHtml: "" },
    destinations: [],
    hotels: [],
    restaurants: [],
    shopping: [],
    experiences: [],
    transport: [],
    places: [],
    prepTasks: [],
    prepTips: [],
    images: {},
    days: [
      {
        date: "2026-11-10", city: "northgate", title: "A day", summary: "A walk", status: "planned", html: "", path: "itinerary/days/2026-11-10.md",
        stops: [
          { title: "Train (booked, 1st class)", kind: "sight" },
          { title: "Walk", kind: "sight" },
        ],
      },
    ],
    changesets: [],
    budget: { rows: [], summaryHtml: "" },
    pages: [],
  }) as unknown as ContentBundle;

const translate = (es: Record<string, string>) => {
  const b = bundle();
  const done = new Map(collect([b], SALT).map((s) => [s.hash, es[s.text] ?? s.text]));
  return applyTranslations(b, SALT, done) as ContentBundle;
};

describe("the translated family file", () => {
  it("passes with the Spanish text in place, and loses a translated booking note", () => {
    const out = JSON.parse(familyJson(translate({ "A day": "Un día", "Train (booked, 1st class)": "Tren (reservado, 1.ª clase)", Walk: "Paseo (sin reserva)" })));
    expect(out.days[0].title).toBe("Un día");
    expect(out.days[0].stops.map((s: { title: string }) => s.title)).toEqual(["Tren", "Paseo"]);
  });

  // A changed price never gets this far: the translation check keeps the English (i18n/trusted.ts).
  it("rejects Spanish that leaks a booking detail", () => {
    for (const es of ["Reservado por Casey", "No reembolsable", "Asiento 3A", "Reservar antes del viernes"])
      expect(() => familyJson(translate({ "A walk": es })), es).toThrow(/family plan rejected/);
  });
});
