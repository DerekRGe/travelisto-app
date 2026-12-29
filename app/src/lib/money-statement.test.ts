/** D.9 (W-F6): the one sentence each money page opens with, over its cases, in English and Spanish. */
import { describe, expect, it } from "vitest";
import { CATALOGS } from "@/i18n";
import { budgetSentence, firmnessLine, spendSentence } from "./money-statement";

const en = CATALOGS.en.money.statement;
const es = CATALOGS["es-MX"].money.statement;
// Whole units, as the Budget shows them; "XS" stands for whichever currency is shown (no real code in the engine).
const fmt = (v: number) => `XS${Math.round(Math.abs(v)).toLocaleString("en")}`;

describe("Budget: are we within the target?", () => {
  it("under the target", () => {
    expect(budgetSentence({ expected: 1083, target: 1461, about: false }, fmt, en.budget)).toEqual({ text: "We expect to spend XS1,083 each, XS378 under our target of XS1,461.", over: false });
    expect(budgetSentence({ expected: 1083, target: 1461, about: false }, fmt, es.budget).text).toBe("Esperamos gastar XS1,083 por persona, XS378 menos que nuestra meta de XS1,461.");
  });
  it("over the target, flagged as a problem", () => {
    expect(budgetSentence({ expected: 1547, target: 1461, about: false }, fmt, en.budget)).toEqual({ text: "We expect to spend XS1,547 each, XS86 over our target of XS1,461.", over: true });
    expect(budgetSentence({ expected: 1547, target: 1461, about: false }, fmt, es.budget).text).toBe("Esperamos gastar XS1,547 por persona, XS86 más que nuestra meta de XS1,461.");
  });
  it("exactly on the target, including a difference that rounds to nothing", () => {
    for (const expected of [1461, 1461.3, 1460.6]) {
      expect(budgetSentence({ expected, target: 1461, about: false }, fmt, en.budget)).toEqual({ text: "We expect to spend XS1,461 each, right on our target.", over: false });
    }
    expect(budgetSentence({ expected: 1461, target: 1461, about: false }, fmt, es.budget).text).toBe("Esperamos gastar XS1,461 por persona, justo lo de nuestra meta.");
  });
  it("with no target (a new trip has none), what we expect to spend each", () => {
    expect(budgetSentence({ expected: 980, about: false }, fmt, en.budget)).toEqual({ text: "We expect to spend XS980 each.", over: false });
    expect(budgetSentence({ expected: 980, about: false }, fmt, es.budget).text).toBe("Esperamos gastar XS980 por persona.");
  });
  it("on rates that are not today's, says about (D.1)", () => {
    expect(budgetSentence({ expected: 1083, target: 1461, about: true }, fmt, en.budget).text).toBe("We expect to spend about XS1,083 each, XS378 under our target of XS1,461.");
    expect(budgetSentence({ expected: 980, about: true }, fmt, en.budget).text).toBe("We expect to spend about XS980 each.");
    expect(budgetSentence({ expected: 1461, target: 1461, about: true }, fmt, es.budget).text).toBe("Esperamos gastar unos XS1,461 por persona, justo lo de nuestra meta.");
  });
});

describe("Budget: how firm the number is, once, in plain words", () => {
  it("nothing booked or found", () => {
    expect(firmnessLine({ booked: 0, quoted: 0, estimate: 1083 }, fmt, en.firmness)).toBe("None of it is booked yet: it's all our guess so far.");
    expect(firmnessLine({ booked: 0, quoted: 0.2, estimate: 1083 }, fmt, es.firmness)).toBe("Todavía no hay nada reservado: todo es nuestro cálculo por ahora.");
  });
  it("some booked, some found, the rest a guess", () => {
    expect(firmnessLine({ booked: 300, quoted: 200, estimate: 583 }, fmt, en.firmness)).toBe("XS300 of it is booked and XS200 is a price someone found; the rest is our guess so far.");
    expect(firmnessLine({ booked: 300, quoted: 0, estimate: 583 }, fmt, en.firmness)).toBe("XS300 of it is booked; the rest is our guess so far.");
    expect(firmnessLine({ booked: 0, quoted: 200, estimate: 583 }, fmt, es.firmness)).toBe("XS200 es un precio que alguien encontró; lo demás es nuestro cálculo por ahora.");
  });
  it("all booked, or all found", () => {
    expect(firmnessLine({ booked: 1083, quoted: 0, estimate: 0 }, fmt, en.firmness)).toBe("All of it is booked.");
    expect(firmnessLine({ booked: 0, quoted: 1083, estimate: 0 }, fmt, en.firmness)).toBe("Every price in it is one someone found, but none of it is booked yet.");
    expect(firmnessLine({ booked: 800, quoted: 283, estimate: 0 }, fmt, en.firmness)).toBe("XS800 of it is booked and XS283 is a price someone found.");
  });
});

describe("Spend: what do I owe, or am I owed?", () => {
  const none = { logged: true, owe: [], owed: [], about: false };
  it("nothing logged", () => {
    expect(spendSentence({ ...none, logged: false }, en.spend, "en")).toBe("Nothing is logged yet, so nobody owes anybody.");
    expect(spendSentence({ ...none, logged: false }, es.spend, "es-MX")).toBe("Todavía no hay nada registrado, así que nadie le debe a nadie.");
  });
  it("settled", () => {
    expect(spendSentence(none, en.spend, "en")).toBe("You're all square: you don't owe anyone and nobody owes you.");
    expect(spendSentence(none, es.spend, "es-MX")).toBe("Estás a mano: no le debes a nadie y nadie te debe.");
  });
  it("I owe one person, or several", () => {
    expect(spendSentence({ ...none, owe: [{ who: "Casey", amount: "XS42.50" }] }, en.spend, "en")).toBe("You owe Casey XS42.50.");
    expect(spendSentence({ ...none, owe: [{ who: "Casey", amount: "XS42.50" }] }, es.spend, "es-MX")).toBe("Le debes XS42.50 a Casey.");
    const two = { ...none, owe: [{ who: "Casey", amount: "XS40.00" }, { who: "Blair", amount: "XS20.00" }], oweTotal: "XS60.00" };
    expect(spendSentence(two, en.spend, "en")).toBe("You owe XS60.00 in all: XS40.00 to Casey and XS20.00 to Blair.");
    expect(spendSentence(two, es.spend, "es-MX")).toBe("Debes XS60.00 en total: XS40.00 a Casey y XS20.00 a Blair.");
  });
  it("I am owed by one person, or several", () => {
    expect(spendSentence({ ...none, owed: [{ who: "Blair", amount: "XS75.50" }] }, en.spend, "en")).toBe("Blair owes you XS75.50.");
    expect(spendSentence({ ...none, owed: [{ who: "Blair", amount: "XS75.50" }] }, es.spend, "es-MX")).toBe("Blair te debe XS75.50.");
    const two = { ...none, owed: [{ who: "Blair", amount: "XS50.00" }, { who: "Casey", amount: "XS25.50" }], owedTotal: "XS75.50" };
    expect(spendSentence(two, en.spend, "en")).toBe("You're owed XS75.50 in all: XS50.00 from Blair and XS25.50 from Casey.");
    expect(spendSentence(two, es.spend, "es-MX")).toBe("Te deben XS75.50 en total: XS50.00 de Blair y XS25.50 de Casey.");
  });
  it("never says all square when who owes whom cannot be worked out (Q.3, N4)", () => {
    const unknown = { ...none, logged: true, unavailable: true };
    expect(spendSentence(unknown, en.spend, "en")).toBe(en.spend.unavailable);
    expect(spendSentence(unknown, es.spend, "es-MX")).toBe(es.spend.unavailable);
    expect(spendSentence(unknown, en.spend, "en")).not.toBe(en.spend.square);
    expect(en.spend.unavailable).not.toMatch(/square/i);
  });
  it("on rates that are not today's, says about", () => {
    expect(spendSentence({ ...none, owe: [{ who: "Casey", amount: "XS42.50" }], about: true }, en.spend, "en")).toBe("You owe Casey about XS42.50.");
    expect(spendSentence({ ...none, owed: [{ who: "Blair", amount: "XS75.50" }], about: true }, es.spend, "es-MX")).toBe("Blair te debe unos XS75.50.");
  });
});
