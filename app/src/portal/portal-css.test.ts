/**
 * The portal's stylesheet: every stored-dark rule can match. A selector that nests `:root` inside `:root` never matches anything,
 * which is how the Open button kept the light look's colours in dark (roadmap D.14, P-F11).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the portal's stylesheet", () => {
  it("has no selector with :root inside :root, which can never match", () => {
    for (const file of ["./portal.css", "../index.css"]) expect(css(file)).not.toMatch(/:root(\[[^\]]*\])?\s+:root/);
  });

  it("gives the Open button its dark colours in dark, as the trip mark beside it", () => {
    expect(css("./portal.css")).toMatch(/:root\[data-theme="dark"\] \.next-open \{[^}]*--tc-edge-d[^}]*--tc-glyph-d/);
  });
});
