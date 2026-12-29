import { describe, expect, it } from "vitest";
import { prepare } from "./prepare";

describe("each person's progress in Spanish (roadmap D.8: words, not rings)", () => {
  it("agrees with the count", () => {
    expect(prepare.doneOf("Tú", 0, 56)).toBe("Tú: 0 de 56 listos");
    expect(prepare.doneOf("Tú", 1, 56)).toBe("Tú: 1 de 56 listo");
    expect(prepare.doneOf("Tú", 2, 56)).toBe("Tú: 2 de 56 listos");
  });
});
