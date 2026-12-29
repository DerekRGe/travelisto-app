// The roll-up's approximate percentiles (worker/log-routes.ts). Lives with the worker so scripts never import worker modules.
import { describe, expect, it } from "vitest";
import { percentile } from "./log-routes";

describe("log roll-up percentiles", () => {
  it("reads approximate percentiles off the duration buckets", () => {
    expect(percentile([10, 0, 0, 0, 0], 40, 0.5)).toBe(40);
    expect(percentile([5, 4, 1, 0, 0], 900, 0.5)).toBe(50);
    expect(percentile([5, 4, 1, 0, 0], 900, 0.95)).toBe(900);
    expect(percentile([0, 0, 0, 0, 2], 7000, 0.95)).toBe(7000);
    expect(percentile([0, 0, 0, 0, 0], 0, 0.5)).toBeNull();
  });
});
