import { describe, expect, it, vi } from "vitest";
import { commonsPhoto, type Fetch, reusableLicence, titleNames } from "./commons-photo";
import { ImageRow } from "../src/shared/schema";
import { photoRuleProblems } from "../src/shared/photo-rule";

/** A Commons file as imageinfo answers it. */
const file = (title: string, licence: string, o: { artist?: string; url?: string; width?: number } = {}) => ({
  title,
  imageinfo: [
    {
      thumburl: `https://upload.example.test/${encodeURIComponent(title)}/1600px.jpg`,
      url: `https://upload.example.test/${encodeURIComponent(title)}`,
      descriptionurl: `https://commons.wikimedia.org/wiki/${title.replace(/ /g, "_")}`,
      width: o.width ?? 3000,
      extmetadata: {
        LicenseShortName: { value: licence },
        ...(o.url === "" ? {} : { LicenseUrl: { value: o.url ?? "https://creativecommons.org/licenses/by-sa/4.0" } }),
        ...(o.artist === "" ? {} : { Artist: { value: `<a href="//commons.wikimedia.org/wiki/User:A">${o.artist ?? "A. Person"}</a>` } }),
      },
    },
  ],
});

/** A mocked Wikipedia and Commons: the lead image, the search and the files' records. */
function wiki(lead: (string | { title: string; file: string })[], search: string[], files: ReturnType<typeof file>[]) {
  return vi.fn<Fetch>(async (input) => {
    const u = new URL(String(input));
    const p = u.searchParams;
    if (u.hostname === "en.wikipedia.org") return Response.json({ query: { pages: lead.map((l, index) => {
      const { title, file: f } = typeof l === "string" ? { title: l.replace(/^File:|\.[a-z]+$/g, ""), file: l } : l;
      return { title, index, pageimage: f.replace(/^File:/, "") };
    }) } });
    if (p.get("list") === "search") return Response.json({ query: { search: search.map((title) => ({ title })) } });
    if (p.get("prop") === "imageinfo") return Response.json({ query: { pages: files.filter((f) => p.get("titles")!.split("|").includes(f.title)) } });
    return new Response("unexpected", { status: 500 });
  });
}

describe("which licences are taken", () => {
  it.each([
    ["CC BY-SA 4.0", "open-license"],
    ["CC BY 2.0", "open-license"],
    ["CC BY-SA 3.0 de", "open-license"],
    ["CC0", "public-domain"],
    ["Public domain", "public-domain"],
    ["PDM 1.0", "public-domain"],
    ["CC BY-NC 2.0", null],
    ["CC BY-ND 4.0", null],
    ["CC BY-NC-SA 4.0", null],
    ["GFDL", null],
    ["Fair use", null],
    ["All rights reserved", null],
    ["", null],
  ])("%s → %s", (licence, basis) => expect(reusableLicence(licence)).toBe(basis));
});

describe("a lookup", () => {
  it("takes the lead image when its licence permits reuse, and writes the whole record, which the open rule accepts", async () => {
    const fetch = wiki(["File:Belém riverside walk.jpg"], [], [file("File:Belém riverside walk.jpg", "CC BY-SA 4.0", { artist: "Jane Doe" })]);
    const found = await commonsPhoto("Belém riverside walk", { fetch, today: "2026-12-08" });
    expect(found.photo?.file).toBe("File:Belém riverside walk.jpg");
    expect(found.photo?.record).toMatchObject({
      credit: "Photo: Jane Doe / Wikimedia Commons",
      license: "CC BY-SA 4.0",
      license_url: "https://creativecommons.org/licenses/by-sa/4.0",
      creator: "Jane Doe",
      source_url: "https://commons.wikimedia.org/wiki/File:Belém_riverside_walk.jpg",
      permission: "open-license",
      checked_on: "2026-12-08",
    });
    const row = ImageRow.parse({ id: "lx-belem-walk", file: "0123456789ab", ...found.photo!.record });
    expect(photoRuleProblems(row, "open")).toEqual([]);
    // Every call carried a timeout.
    expect(fetch.mock.calls).not.toHaveLength(0);
    for (const [, init] of fetch.mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a non-free licence and goes on to a free one", async () => {
    const fetch = wiki(["File:Pier NC.jpg"], ["File:Pier free.jpg"], [file("File:Pier NC.jpg", "CC BY-NC 2.0"), file("File:Pier free.jpg", "CC0", { url: "" })]);
    const found = await commonsPhoto("Pier", { fetch });
    expect(found.refused).toEqual([{ file: "File:Pier NC.jpg", why: 'licence "CC BY-NC 2.0" does not permit reuse with attribution' }]);
    expect(found.photo?.file).toBe("File:Pier free.jpg");
    expect(found.photo?.record.permission).toBe("public-domain");
  });

  it("finds nothing when every file is non-free, too small, or has no author to credit", async () => {
    const fetch = wiki(
      [],
      ["File:A.jpg", "File:B.jpg", "File:C.jpg", "File:D.svg"],
      [file("File:A.jpg", "All rights reserved"), file("File:B.jpg", "CC BY 4.0", { width: 400 }), file("File:C.jpg", "CC BY 4.0", { artist: "" }), file("File:D.svg", "CC0")],
    );
    const found = await commonsPhoto("A B C D", { fetch });
    expect(found.photo).toBeUndefined();
    expect(found.refused.map((r) => r.file)).toEqual(["File:A.jpg", "File:B.jpg", "File:C.jpg", "File:D.svg"]);
  });

  it("judges a lead image by its article's title, not by what the file is called", async () => {
    const free = [file("File:IMG 1.jpg", "CC0"), file("File:Lantern Farm.jpg", "CC0")];
    expect((await commonsPhoto("Lantern Farm", { fetch: wiki([{ title: "Lantern Farm", file: "File:IMG 1.jpg" }], [], free) })).photo?.file).toBe("File:IMG 1.jpg");
    expect((await commonsPhoto("Lantern Farm", { fetch: wiki([{ title: "Dairy farming", file: "File:Lantern Farm.jpg" }], [], free) })).photo).toBeUndefined();
  });

  it("does not take a file that does not name the place, however free it is", async () => {
    const fetch = wiki(["File:IMG 1.jpg"], ["File:Harbour skyline.jpg", "File:Harbour Lantern Farm gate.jpg"], [file("File:IMG 1.jpg", "CC0"), file("File:Harbour skyline.jpg", "CC0"), file("File:Harbour Lantern Farm gate.jpg", "CC0")]);
    const found = await commonsPhoto("Harbour Lantern Farm", { fetch });
    expect(found.photo?.file).toBe("File:Harbour Lantern Farm gate.jpg");
    expect(found.refused.map((r) => r.file)).toEqual(["File:IMG 1.jpg", "File:Harbour skyline.jpg"]);
  });

  it.each([
    ["Belém Tower (Lisbon)", "Belem Tower", true],
    ["Portrait of Lantern Smith", "The Lantern Show", false],
    ["House in Millbrook", "Millbrook Winery", false],
    ["Night market", "Riverside Night Market", true],
    ["Anything", "E8", true],
  ])("a file titled %s for %s: %s", (title, place, ok) => expect(titleNames(title, place)).toBe(ok));

  it("passes on a refused answer as an error", async () => {
    const fetch = vi.fn<Fetch>(async () => new Response("busy", { status: 429 }));
    await expect(commonsPhoto("Pier", { fetch })).rejects.toThrow(/429/);
  });
});
