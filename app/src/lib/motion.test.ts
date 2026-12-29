import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollBehavior } from "./motion";

afterEach(() => vi.unstubAllGlobals());

describe("scrollBehavior", () => {
  it("is instant when the person prefers reduced motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce") }));
    expect(scrollBehavior()).toBe("auto");
  });
  it("is smooth otherwise", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(scrollBehavior()).toBe("smooth");
  });
});
