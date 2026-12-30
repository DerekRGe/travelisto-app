import { expect, it } from "vitest";
import { split } from "./split";

it("splits a bill between three", () => {
  const shares = split(1000, 3);
  expect(shares).toHaveLength(3);
});
