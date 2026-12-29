import { describe, expect, it } from "vitest";
import { checkShares, evenParts, partsOf, shareFraction, round2, sharesAddUp, type Shares } from "./shares";

const sharesSum = (shares: Shares) => round2(Object.values(shares).reduce((a, v) => a + v, 0));

const three = ["Alex", "Blair", "Casey"];
describe("evenParts", () => {
  it("splits an amount not divisible by 3 into cents that add up exactly", () => {
    expect(evenParts(100, three)).toEqual({ Alex: 33.34, Blair: 33.33, Casey: 33.33 });
    expect(evenParts(0.1, three)).toEqual({ Alex: 0.04, Blair: 0.03, Casey: 0.03 });
  });
  it.each([
    ["CNY", 1574],
    ["AUD", 985.72],
    ["USD", 12.5],
    ["CAD", 99.99],
  ])("adds up in %s", (_c, amount) => {
    expect(sharesSum(evenParts(amount, three))).toBe(amount);
  });
});

describe("shares", () => {
  const e = { amount: 90, split: ["Alex", "Blair"], shares: { Alex: 60, Blair: 30 } };
  it("fractions follow the shares, and equal is the default when shares is null", () => {
    expect(shareFraction(e, "Alex")).toBeCloseTo(2 / 3);
    expect(shareFraction({ ...e, shares: null }, "Alex")).toBe(0.5);
    expect(shareFraction({ ...e, shares: null }, "Casey")).toBe(0);
  });
  it("adds up within a cent, never when short or non-positive", () => {
    expect(sharesAddUp(100, { a: 33.33, b: 33.33, c: 33.33 })).toBe(true);
    expect(sharesAddUp(100, { a: 33, b: 33, c: 33 })).toBe(false);
    expect(sharesAddUp(100, { a: 100, b: 0 })).toBe(false);
  });
  it("partsOf scales a cent of rounding onto the biggest part", () => {
    const p = partsOf({ amount: 100, split: three, shares: { Alex: 33.33, Blair: 33.33, Casey: 33.33 } });
    expect(sharesSum(p)).toBe(100);
  });
  it("checkShares: exactly the people in split", () => {
    expect(checkShares(90, ["Alex", "Blair"], e.shares)).toBeNull();
    expect(checkShares(90, ["Alex", "Blair", "Casey"], e.shares)).toMatch(/exactly/);
    expect(checkShares(90, ["Alex", "Blair"], { Alex: 50, Blair: 30 })).toMatch(/add up/);
    expect(checkShares(90, ["Alex"], null)).toBeNull();
  });
});
