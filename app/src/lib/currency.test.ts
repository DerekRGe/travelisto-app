import { describe, expect, it } from "vitest";
import { fmtLocalText, fmtEstimate, fmtFromLocal } from "./currency";
import { parseEstimate } from "./quotes";
import { tripSettings } from "@/shared/trip-settings";

const r = { rates: { AUD: 5, USD: 7, CAD: 5 } };

describe("display currency", () => {
  it("converts repo price strings and keeps their words", () => {
    expect(fmtLocalText("250-350", "AUD", r)).toBe("A$50–70");
    expect(fmtLocalText("~40 entry + ~120 gondola return (estimate)", "AUD", r)).toBe("~A$8 entry + ~A$24 gondola return (estimate)");
    expect(fmtLocalText("~250-350 (car ~NZD 800-1000 split 3, estimate)", "USD", r)).toBe("~US$36–50 (car ~US$114–143 split 3, estimate)");
    expect(fmtLocalText("1000+", "CAD", r)).toBe("CA$200+");
    expect(fmtLocalText("free", "AUD", r)).toBe("free");
  });
  it("keeps the local currency as it is", () => {
    expect(fmtLocalText("~40 (verify)", tripSettings().money.localCurrency, r)).toBe(`~${tripSettings().money.localSymbol}40 (verify)`);
    expect(fmtLocalText("1,500-2,500", tripSettings().money.localCurrency, r)).toBe(`${tripSettings().money.localSymbol}1,500–2,500`);
  });
  it("formats estimates and amounts", () => {
    const e = parseEstimate("700-950", "per_night")!;
    expect(fmtEstimate(e, "AUD", r)).toBe("~A$140–190/night");
    expect(fmtEstimate(e, tripSettings().money.localCurrency, r)).toBe(e.text);
    expect(fmtEstimate(parseEstimate("800+", "per_person")!, "USD", r)).toBe("~US$114+ pp");
    expect(fmtFromLocal(2100, "AUD", r)).toBe("A$420");
  });
  it("a currency these rates lack shows the trip's own amount, never NaN (Q.3, N4)", () => {
    const own = tripSettings().money.localSymbol;
    expect(fmtFromLocal(2100, "GBP", r)).toBe(`${own}2,100`);
    expect(fmtLocalText("250-350", "GBP", r)).toBe(`${own}250–350`);
    expect(fmtEstimate(parseEstimate("700-950", "per_night")!, "GBP", r)).toBe(parseEstimate("700-950", "per_night")!.text);
    for (const s of [fmtFromLocal(2100, "GBP", r), fmtLocalText("250-350", "GBP", r)]) expect(s).not.toMatch(/NaN/);
  });
});
