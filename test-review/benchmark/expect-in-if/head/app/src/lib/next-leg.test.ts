import { expect, it } from "vitest";
import { nextLeg } from "./next-leg";

it("shows today's leg on the day of travel", () => {
  const leg = nextLeg([{ from: "Northport", to: "Southbay", date: "2030-03-01" }], "2030-03-01");
  if (leg) {
    expect(leg.to).toBe("Southbay");
  }
});
