import { describe, expect, it } from "vitest";
import { canSeeDocument, documentAddQuery, documentFileUrl, looksLikePdf, missingTitles, readDocumentAddQuery } from "./trip-documents";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("trip documents, shared rules", () => {
  it("a PDF starts with %PDF-", () => {
    expect(looksLikePdf(bytes("%PDF-1.7\n"))).toBe(true);
    expect(looksLikePdf(bytes("%PDF"))).toBe(false);
    expect(looksLikePdf(bytes("<html>%PDF-1.7"))).toBe(false);
    expect(looksLikePdf(new Uint8Array())).toBe(false);
  });

  it("the upload's query reads back as it was built", () => {
    const add = { lang: "es-MX" as const, titles: { en: "Guide & map", "es-MX": "Guía y mapa" }, audience: { kind: "named" as const, ids: ["u-1", "u-2"] }, topic: "packing" as const };
    expect(readDocumentAddQuery(documentAddQuery(add))).toEqual({ ok: true, add });
    expect(readDocumentAddQuery(documentAddQuery({ lang: "en", titles: { en: "A" } }))).toEqual({ ok: true, add: { lang: "en", titles: { en: "A" }, audience: { kind: "travelers" }, topic: null } });
  });

  it("refuses an unknown parameter, a repeated title, a long title and a duplicate reader", () => {
    expect(readDocumentAddQuery(new URLSearchParams("lang=en&title.en=A&titel=B")).ok).toBe(false);
    expect(readDocumentAddQuery(new URLSearchParams("lang=en&title.en=A&title.en=B")).ok).toBe(false);
    expect(readDocumentAddQuery(new URLSearchParams(`lang=en&title.en=${"x".repeat(81)}`)).ok).toBe(false);
    expect(readDocumentAddQuery(new URLSearchParams("lang=en&title.en=A&for=u-1&for=u-1")).ok).toBe(false);
    expect(readDocumentAddQuery(new URLSearchParams("lang=en&title.en=A&topic=nowhere")).ok).toBe(false);
  });

  it("names the trip languages still without a title", () => {
    expect(missingTitles({ en: "A" }, ["en", "es-MX"])).toEqual(["es-MX"]);
    expect(missingTitles({ en: "A", "es-MX": " " }, ["en", "es-MX"])).toEqual(["es-MX"]);
    expect(missingTitles({ en: "A" }, ["en"])).toEqual([]);
  });

  it("owners see all; who added one sees it; otherwise every traveler or the named ones", () => {
    const named = { audience: { kind: "named" as const, ids: ["u-casey"] }, addedBy: "u-blair" };
    expect(canSeeDocument(named, { id: "u-alex", owner: true })).toBe(true);
    expect(canSeeDocument(named, { id: "u-blair", owner: false })).toBe(true);
    expect(canSeeDocument(named, { id: "u-casey", owner: false })).toBe(true);
    expect(canSeeDocument(named, { id: "u-dana", owner: false })).toBe(false);
    expect(canSeeDocument({ audience: { kind: "travelers" }, addedBy: "u-blair" }, { id: "u-dana", owner: false })).toBe(true);
  });

  it("a file's address carries its version", () => {
    expect(documentFileUrl("doc-1", "es-MX", 3)).toBe("/api/trip/documents/doc-1/files/es-MX/v/3");
  });
});
