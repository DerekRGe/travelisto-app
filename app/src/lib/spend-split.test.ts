import { describe, expect, it } from "vitest";
import { amountLeft, amountsFromEven, moneyText, parseMoney, splitPayload, splitState } from "./spend-split";

const trav = ["Alex", "Blair", "Casey"];
describe("split editor state", () => {
  it("even keeps the people in trip order and sends no shares", () => {
    expect(splitPayload({ mode: "even", people: ["Casey", "Alex"], amounts: {} }, 50, "Alex", trav)).toEqual({ split: ["Alex", "Casey"], shares: null });
    expect(splitPayload({ mode: "even", people: [], amounts: {} }, 50, "Alex", trav).error).toBe("pickOne");
  });
  it("just me is one person", () => {
    expect(splitPayload({ mode: "me", people: [], amounts: {} }, 50, "Blair", trav)).toEqual({ split: ["Blair"], shares: null });
  });
  it("set amounts must add up; split is the people with an amount", () => {
    const ok = splitPayload({ mode: "amounts", people: [], amounts: { Alex: "30", Casey: "20.50", Blair: "" } }, 50.5, "Alex", trav);
    expect(ok).toEqual({ split: ["Alex", "Casey"], shares: { Alex: 30, Casey: 20.5 } });
    expect(splitPayload({ mode: "amounts", people: [], amounts: { Alex: "30" } }, 50, "Alex", trav).error).toBe("adds");
    expect(amountLeft(50, { Alex: "30" })).toBe(20);
  });
  it("starts amounts from an even split and reads a saved spend back", () => {
    expect(amountsFromEven(100, trav)).toEqual({ Alex: "33.34", Blair: "33.33", Casey: "33.33" });
    expect(splitState({ amount: 50, split: ["Alex", "Blair"], shares: { Alex: 30, Blair: 20 }, paid_by: "Alex" }, trav, "Alex").mode).toBe("amounts");
    expect(splitState({ amount: 50, split: ["Alex"], paid_by: "Alex" }, trav, "Alex").mode).toBe("me");
  });
});

describe("parseMoney", () => {
  const en = { locale: "en-AU", currency: "AUD" };
  const de = { locale: "de-DE", currency: "EUR" };
  const pt = { locale: "pt-PT", currency: "EUR" };

  it("reads a decimal comma", () => {
    expect(parseMoney("12,50", de)).toBe(12.5);
    expect(parseMoney("12,50", en)).toBe(12.5);
    expect(parseMoney("0,5", en)).toBe(0.5);
    expect(parseMoney("€12,50", pt)).toBe(12.5);
  });

  it("reads both separators: the last one is the decimal", () => {
    expect(parseMoney("1.234,50", de)).toBe(1234.5);
    expect(parseMoney("1,234.50", en)).toBe(1234.5);
    expect(parseMoney("1.234,50", en)).toBe(1234.5);
    expect(parseMoney("1,234.50", de)).toBe(1234.5);
    expect(parseMoney("1.234.567,5", de)).toBe(1234567.5);
    expect(parseMoney("1,234,567.5", en)).toBe(1234567.5);
  });

  it("reads a lone separator before three digits by the locale and currency, never by a guess", () => {
    expect(parseMoney("1,234", en)).toBe(1234);
    expect(parseMoney("1.234", en)).toBe(1.234);
    expect(parseMoney("1.234", de)).toBe(1234);
    expect(parseMoney("1,234", de)).toBe(1.234);
    // A currency with no minor unit has no decimals to confuse it with.
    expect(parseMoney("1,234", { locale: "ja-JP", currency: "JPY" })).toBe(1234);
    expect(parseMoney("1.234", { locale: "ja-JP", currency: "JPY" })).toBe(1234);
    // A repeated separator is grouping; a separator after a lone zero is never grouping.
    expect(parseMoney("1,234,567", en)).toBe(1234567);
    expect(parseMoney("1.234.567", de)).toBe(1234567);
    expect(parseMoney("0,500", en)).toBe(0.5);
  });

  it("keeps plain numbers, symbols, spaces and letters as before", () => {
    expect(parseMoney("12.5", en)).toBe(12.5);
    expect(parseMoney("108", en)).toBe(108);
    expect(parseMoney("A$ 12.50", en)).toBe(12.5);
    expect(parseMoney("1 234,50", de)).toBe(1234.5);
    expect(parseMoney("1\u202f234,50", { locale: "fr-FR", currency: "EUR" })).toBe(1234.5);
    expect(parseMoney("", en)).toBe(0);
  });

  it("is not a number when the separators make no sense", () => {
    expect(parseMoney("1.2.3", en)).toBeNaN();
    expect(parseMoney("12,50,3", en)).toBeNaN();
    expect(parseMoney("1,50.25,3", en)).toBeNaN();
  });

  it("types in a decimal comma into set amounts", () => {
    expect(amountLeft(50.5, { Alex: "30", Casey: "20,50" }, de)).toBe(0);
  });
});

it("moneyText reads back to the same number in any locale and currency", () => {
  for (const n of [12.345, 1234.5, 999.999, 0.125, 5, 1234.567]) {
    for (const where of [{ currency: "JPY" }, { currency: "AUD" }, { locale: "de-DE", currency: "EUR" }, { locale: "de-DE", currency: "JPY" }]) expect(parseMoney(moneyText(n), where)).toBe(n);
  }
});
