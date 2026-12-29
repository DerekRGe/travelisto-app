import { describe, expect, it } from "vitest";
import { tripSettings } from "@/shared/trip-settings";
import { money, planningRates } from "@/components/budget/model";
import { fmtStamp, localRate, inCardUnit, normaliseQuote, type QuoteContext } from "./quotes";

const rates = { rates: { AUD: 4.6473, USD: 6.6504, CAD: 4.7237 } };
const context: QuoteContext = {
  rates,
  nights: () => 3,
  party: () => 3,
};

describe("quote currency conversion", () => {
  it("plans with the newest daily rate the app has, else none (no rates are built into the engine)", () => {
    const latest = { date: "2027-01-04", rate_date: "2027-01-02", rates: { AUD: 4.6, USD: 6.6, CAD: 4.7 }, source: "ecb" as const };
    expect(planningRates(latest)).toEqual({ rates: { AUD: 4.6, USD: 6.6, CAD: 4.7 }, fallback: false, none: false, asOf: "2027-01-02" });
    expect(planningRates(null)).toMatchObject({ fallback: true, none: true, rates: {} });
  });

  it("converts CAD quotes into the budget currency", () => {
    expect(localRate("CAD", rates)).toBe(4.7237);
    expect(
      normaliseQuote({ target_id: "hotel-test", amount: 100, currency: "CAD", basis: "per_night" }, context).totalLocal,
    ).toBeCloseTo(1_417.11);
  });

  it("formats CAD totals", () => {
    expect(money(472.37, "CAD", rates)).toBe("CA$100");
  });
});

describe("quotes on cards", () => {
  const stay = { target_id: "ch-lamb-yard", amount: 712.26, currency: "AUD", basis: "total" } as const;

  it("shows a hotel's stay total per night", () => {
    expect(inCardUnit(stay, "per_night", context)).toEqual({ amount: 237, currency: "AUD", basis: "per_night" });
  });

  it("keeps the total when the stay length is unknown", () => {
    expect(inCardUnit(stay, "per_night", { ...context, nights: () => undefined })).toBe(stay);
  });

  it("leaves per-night and per-person quotes alone", () => {
    const q = { ...stay, amount: 240, basis: "per_night" } as const;
    expect(inCardUnit(q, "per_night", context)).toBe(q);
  });
});

describe("quote timestamps", () => {
  it("show the time in the trip's time zone, not the device's", () => {
    const before = process.env.TZ;
    process.env.TZ = "Asia/Tokyo"; // the device is 9 hours ahead of the fixture trip's Europe/Lisbon in January
    try {
      expect(tripSettings().timeZone).toBe("Europe/Lisbon");
      const shown = fmtStamp("2031-01-01T23:30:00Z");
      expect(shown).toContain("23:30");
      expect(shown).toContain("1 Jan");
      expect(shown).not.toContain("08:30");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});
