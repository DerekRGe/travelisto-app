import { describe, expect, it } from "vitest";
import { LANGS } from "@/shared/languages";
import { CATALOGS } from "./index";

describe("the languages registry", () => {
  it("lists exactly the languages that have an interface catalogue", () => {
    expect([...LANGS].sort()).toEqual(Object.keys(CATALOGS).sort());
  });
});
