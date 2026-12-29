import { describe, expect, it } from "vitest";
import { CatalogPlaceInput } from "@/shared/catalogue";
import { formOf, inputOf } from "./catalogue-form";

const place = { id: "cp-aaaaaaaaaa", kind: "restaurant" as const, name_en: "Pier Fish Shack", lat: 38.6, lng: -8.3, locality: "Lisbon", visit_minutes: 60, url: "https://example.test/pier" };

describe("the catalogue place form", () => {
  it("round-trips a place into the strict input the Worker takes, leaving empty optional facts out", () => {
    const r = inputOf({ ...formOf(place), locality: "  " });
    expect(r).toEqual({ input: { kind: "restaurant", name_en: "Pier Fish Shack", lat: 38.6, lng: -8.3, visit_minutes: 60, url: "https://example.test/pier" } });
    expect(CatalogPlaceInput.safeParse("input" in r ? r.input : null).success).toBe(true);
  });
  it("names every wrong field and sends nothing", () => {
    const r = inputOf({ ...formOf(place), name_en: " ", lat: "91", lng: "x", visit_minutes: "2", url: "ftp://x" });
    expect(r).toEqual({ errors: { name_en: true, lat: true, lng: true, visit_minutes: true, url: true } });
  });
  it("accepts an empty visit time and link", () => {
    const r = inputOf({ ...formOf(place), visit_minutes: "", url: "" });
    expect("input" in r && r.input.visit_minutes).toBeUndefined();
  });
});
