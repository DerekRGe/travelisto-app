// @vitest-environment jsdom
/** Where Back goes from a document, and the name a file is handed on with (roadmap F.5; docs/evidence/F.2/reader.md). */
import { describe, expect, it } from "vitest";
import { t } from "@/i18n";
import { installFixtureSettings } from "@/test/trip-settings";
import { documentFileName, readerBack } from "./document-reader";

installFixtureSettings();

describe("Back from a document", () => {
  it("returns to the page the person came from, at their place, named by its nav word", () => {
    expect(readerBack("/prepare?topic=packing#bags", "planning")).toEqual({ to: "/prepare?topic=packing#bags", label: "Prepare", restore: true });
    expect(readerBack("/documents", "planning")).toEqual({ to: "/documents", label: t.documents.title, restore: true });
  });

  it("goes to Documents on a direct visit, or when the only page known is a document", () => {
    expect(readerBack(null, "planning")).toEqual({ to: "/documents", label: t.documents.title });
    expect(readerBack("/documents/d1", "trip")).toEqual({ to: "/documents", label: t.documents.title });
  });

  it("never leaves the app", () => {
    expect(readerBack("//elsewhere.example/x", "planning").to).toBe("/documents");
    expect(readerBack("https://elsewhere.example/", "planning").to).toBe("/documents");
  });
});

describe("the file's name", () => {
  it("is the title, without what a file name can't hold", () => {
    expect(documentFileName("Packing: what/why?")).toBe("Packing what why.pdf");
    expect(documentFileName("  ")).toBe(`${t.documents.title}.pdf`);
  });
});
