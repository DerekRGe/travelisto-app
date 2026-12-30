import { expect, it } from "vitest";
import { parseMoney } from "./money";

it("reads the amounts people type", () => {
  expect(parseMoney("1,250")).toBe(125000);
  expect(parseMoney("12.50")).toBe(1250);
  expect(parseMoney("")).toBeNull();
});
