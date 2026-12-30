/** Roadmap G.5: no interface text names one AI. The names come from the trip's state (src/shared/assistants.ts). */
import { describe, expect, it } from "vitest";
import { ASSISTANT_PRODUCTS } from "@/shared/assistants";
import { installFixtureSettings } from "@/test/trip-settings";
import { CATALOGS } from "./index";

installFixtureSettings();
const NAMES = new RegExp(Object.values(ASSISTANT_PRODUCTS).flatMap((p) => [p.product, p.maker]).filter((n) => n !== "Google").join("|"), "i");

/** Every text in a catalog, a function as its source (so what it would say is read without guessing its arguments). */
function naming(value: unknown, path: string): string[] {
  if (typeof value === "string" || typeof value === "function") return NAMES.test(String(value)) ? [path] : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => naming(v, `${path}.${k}`));
}

describe("the interface text", () => {
  it.each(Object.entries(CATALOGS))("%s names no AI or its maker", (lang, catalog) => {
    expect(naming(catalog, lang)).toEqual([]);
  });
});
