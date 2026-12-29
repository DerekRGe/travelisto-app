import { describe, expect, it } from "vitest";
import { nameKey } from "./name-key";

describe("nameKey", () => {
  it("folds letter case beyond A-Z, composition and surrounding spaces", () => {
    expect(nameKey("Élodie")).toBe(nameKey("élodie"));
    expect(nameKey("Élodie")).toBe(nameKey("Élodie"));
    expect(nameKey("  Zoë ")).toBe(nameKey("ZOË"));
  });
  it("keeps different names apart", () => {
    expect(nameKey("Elodie")).not.toBe(nameKey("Élodie"));
    expect(nameKey("Sam")).not.toBe(nameKey("Sami"));
  });
});
