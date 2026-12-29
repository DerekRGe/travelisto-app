import { describe, expect, it } from "vitest";
import type { FxLock, FxRates } from "./api";
import { convert, fromEcb, hasRate, localPer, locked, lockFx, rateLabel, rateOf, rateValue, toLocal } from "./fx";
import { tripSettings } from "./trip-settings";

const day: FxRates = { date: "2026-11-07", rate_date: "2026-11-06", rates: { AUD: 4.6, USD: 7.1, CAD: 5.1 }, source: "ecb" };

describe("fromEcb", () => {
  it("flips the source's 'per local unit' rates to local per unit", () => {
    const r = fromEcb("2026-09-29", "2026-09-29", { AUD: 0.21297, USD: 0.14918, CAD: 0.21153 });
    expect(r).toMatchObject({ date: "2026-09-29", source: "ecb", rates: { AUD: 4.6955, USD: 6.7033, CAD: 4.7275 } });
  });
  it("keeps whatever currencies the answer has (D.3: any of the trip's), and leaves out what is not a rate", () => {
    const r = fromEcb("2026-09-29", "2026-09-29", { XAB: 0.5, XBC: 0, bad: 2 });
    expect(r.rates).toEqual({ XAB: 2 });
  });
});

describe("rates for any currency (D.3)", () => {
  const fourth: FxRates = { ...day, rates: { ...day.rates, XAB: 0.25 } };
  it("converts between any two of the trip's currencies through the trip's own", () => {
    // 100 XAB is 25 in the trip's currency, which is 25 / 4.6 AUD.
    expect(convert(toLocal(100, "XAB", fourth)!, "AUD", fourth)).toBeCloseTo(25 / 4.6, 6);
    expect(convert(toLocal(10, "USD", fourth)!, "XAB", fourth)).toBeCloseTo(284, 6);
    expect(rateOf(tripSettings().money.localCurrency, fourth)).toBe(1);
  });
  it("has no rate for a currency the day does not carry, and never makes one up", () => {
    expect(hasRate("XBC", fourth)).toBe(false);
    // Q.3 (N4): no rate is unavailable (undefined), never a NaN that arithmetic would carry on with.
    expect(toLocal(10, "XBC", fourth)).toBeUndefined();
    expect(convert(10, "XBC", fourth)).toBeUndefined();
    expect(localPer("XBC", fourth)).toBeUndefined();
    expect(rateValue("XBC", fourth)).toBeUndefined();
    expect(convert(10, "XBC", { rates: { XBC: Number.NaN } })).toBeUndefined();
    expect(lockFx(fourth, 10, "XBC")).toEqual({ fx: null, local: null });
  });
  it("reads a lock saved before D.3, whose rates are lower-case keys of its own", () => {
    const old = { date: "2026-10-01", rate_date: "2026-10-01", aud: 4.65, usd: 6.7, cad: 4.7, source: "ecb", card: null } as unknown as FxLock;
    expect(rateOf("AUD", old)).toBe(4.65);
    expect(convert(465, "AUD", old)).toBeCloseTo(100);
    expect(rateLabel("USD", old)).toMatch(/^1 USD = .*6\.7000 \(ECB 2026-10-01\)$/);
  });
});

describe("lockFx", () => {
  it("locks a foreign amount to the day's rate", () => {
    const lock = locked(lockFx(day, 100, "AUD"));
    expect(lock?.local).toBe(460);
    expect(lock?.fx.card).toBeNull();
    expect(convert(lock!.local, "AUD", lock!.fx)).toBeCloseTo(100);
  });

  it("uses the card's real rate for the charged currency", () => {
    const lock = locked(lockFx(day, 500, tripSettings().money.localCurrency, { charged_amount: 112, charged_currency: "AUD" }))!;
    expect(lock.local).toBe(500);
    expect(lock.fx.card).toBe("AUD");
    expect(convert(lock.local, "AUD", lock.fx)).toBeCloseTo(112, 2);
    // Other currencies keep the ECB rate.
    expect(lock.fx.rates.CAD).toBe(5.1);
    expect(rateLabel("AUD", lock.fx)).toMatch(/card rate/);
  });

  it("ignores a charge in the same currency", () => {
    const lock = locked(lockFx(day, 100, "AUD", { charged_amount: 100, charged_currency: "AUD" }));
    expect(lock?.fx.card).toBeNull();
  });
});
