import { describe, expect, it } from "vitest";
import { ImageRecord, ImageRow } from "../src/shared/schema";
import { commonsProvenance, MODIFICATIONS, manualProvenance, openverseLicense, openverseProvenance } from "./image-provenance";

const today = "2026-11-03";
const row = { id: "bj-a", file: "0123456789ab", source_url: "https://example.org/a" };

describe("image provenance", () => {
  it("fills a Commons file's attribution from its metadata", () => {
    const p = commonsProvenance({ title: "File:Old Wall.jpg", artist: "Jane Doe", attribution: "", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0" }, today);
    expect(p).toMatchObject({ permission: "open-license", creator: "Jane Doe", license: "CC BY-SA 4.0", title: "Old Wall", checked_on: today, modifications: MODIFICATIONS });
    expect(ImageRow.safeParse({ ...row, ...p }).success).toBe(true);
  });

  it("uses the author's requested attribution over the uploader", () => {
    expect(commonsProvenance({ title: "File:X.jpg", artist: "Uploader", attribution: "Reinhold Möller", license: "CC BY-SA 4.0", licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0" }, today).creator).toBe("Reinhold Möller");
  });

  it("reads the name out of an author's sentence instead of cutting it off", () => {
    expect(commonsProvenance({ title: "File:X.jpg", artist: "This Photo was taken by Supanut Arunoprayote. Feel free to use any of my images, but please mention me as the author", attribution: "", license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0" }, today).creator).toBe("Supanut Arunoprayote");
  });

  it("refuses a Commons file with a licence that doesn't allow our edits or has no author", () => {
    expect(() => commonsProvenance({ title: "File:X.jpg", artist: "A", attribution: "", license: "CC BY-ND 4.0", licenseUrl: "https://creativecommons.org/licenses/by-nd/4.0" }, today)).toThrow(/licence/);
    expect(() => commonsProvenance({ title: "File:X.jpg", artist: "", attribution: "", license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0" }, today)).toThrow(/author/);
  });

  it("records a web image with no stated permission as credited: its source page, credit and the day it was found", () => {
    const p = manualProvenance({}, today);
    expect(p).toEqual({ title: undefined, creator: undefined, modifications: MODIFICATIONS, permission: "credited", checked_on: today });
    expect(p.evidence).toBeUndefined();
    expect(() => manualProvenance({ license: "CC BY 2.0" }, today)).toThrow(/no licence/);
    const credited = { ...row, ...p, credit: "Photo: Example Guide" };
    expect(ImageRow.safeParse(credited).success).toBe(true);
    // Each of the three is required, the source as a web address, and no licence is claimed.
    expect(ImageRow.safeParse({ ...credited, credit: "" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...credited, source_url: "" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...credited, source_url: "a guide book" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...credited, checked_on: "" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...credited, license: "CC BY 2.0" }).success).toBe(false);
    // A credit of spaces is none; the source is a real http(s) address; the date a real day; and no licence link either.
    expect(ImageRow.safeParse({ ...credited, credit: "   " }).success).toBe(false);
    for (const source_url of ["https://", "http:// example.org/a", "ftp://example.org/a", "javascript:alert(1)", "https://exa mple.org"]) expect(ImageRow.safeParse({ ...credited, source_url }).success, source_url).toBe(false);
    expect(ImageRow.safeParse({ ...credited, checked_on: "2026-02-30" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...credited, license_url: "https://creativecommons.org/licenses/by/2.0" }).success).toBe(false);
  });

  it("the shared catalogue takes a credited photo by the same rule: source, credit and date, each required", () => {
    const credited = { file: row.file, source_url: row.source_url, credit: "Photo: Example Guide", permission: "credited", checked_on: today, modifications: MODIFICATIONS };
    expect(ImageRecord.safeParse(credited).success).toBe(true);
    for (const [field, path] of [["source_url", "source_url"], ["credit", "credit"], ["checked_on", "checked_on"]] as const) {
      const refused = ImageRecord.safeParse({ ...credited, [field]: undefined });
      expect(refused.success, field).toBe(false);
      expect(refused.error?.issues.map((i) => i.path.join(".")), field).toEqual([path]);
    }
    expect(ImageRecord.safeParse({ ...credited, license: "CC BY 2.0" }).success).toBe(false);
    expect(ImageRecord.safeParse({ ...credited, license_url: "https://creativecommons.org/licenses/by/2.0" }).success).toBe(false);
    expect(ImageRecord.safeParse({ ...credited, credit: " " }).success).toBe(false);
    expect(ImageRecord.safeParse({ ...credited, source_url: "https://" }).success).toBe(false);
    expect(ImageRecord.safeParse({ ...credited, checked_on: "2026-13-01" }).success).toBe(false);
    // Records from before the rule still pass.
    expect(ImageRecord.safeParse({ ...credited, permission: "permission-granted", evidence: "Email from the venue" }).success).toBe(true);
    expect(ImageRecord.safeParse({ file: row.file, permission: "unresolved", evidence: "no licence shown", checked_on: today }).success).toBe(true);
  });

  it("refuses a stated permission that is not one, or has no evidence", () => {
    expect(() => manualProvenance({ permission: "unresolved", evidence: "not sure" }, today)).toThrow(/permission/);
    expect(() => manualProvenance({ permission: "permission-granted" }, today)).toThrow(/evidence/);
    expect(manualProvenance({ permission: "permission-granted", evidence: "Email from the venue, 2026-11-03" }, today)).toMatchObject({ permission: "permission-granted", checked_on: today });
  });

  it("validates each permission's required fields", () => {
    const open = { permission: "open-license", license: "CC BY 2.0", license_url: "https://creativecommons.org/licenses/by/2.0", creator: "A", evidence: "checked", checked_on: today, modifications: MODIFICATIONS };
    expect(ImageRow.safeParse({ ...row, ...open }).success).toBe(true);
    expect(ImageRow.safeParse({ ...row, ...open, license_url: "" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...row, ...open, creator: "" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...row, ...open, checked_on: "soon" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...row }).success).toBe(false);
    // An unresolved row can't claim a licence: permission unknown means none is recorded.
    expect(ImageRow.safeParse({ ...row, permission: "unresolved", evidence: "no licence shown", checked_on: today }).success).toBe(true);
    expect(ImageRow.safeParse({ ...row, permission: "unresolved", evidence: "x", checked_on: today, license: "CC BY 2.0" }).success).toBe(false);
  });

  it("takes an Openverse (Flickr) photo on the same licence rules", () => {
    expect(openverseLicense("by-sa", "2.0")).toBe("CC BY-SA 2.0");
    expect(openverseLicense("cc0", "1.0")).toBe("CC0 1.0");
    expect(openverseLicense("pdm", null)).toBe("Public Domain Mark 1.0");
    const rec = { id: "abc", title: "The Roof", creator: "Jane", license: "by", license_version: "2.0", license_url: "https://creativecommons.org/licenses/by/2.0/", foreign_landing_url: "https://www.flickr.com/photos/jane/1", source: "flickr" };
    const p = openverseProvenance(rec, today);
    expect(p).toMatchObject({ permission: "open-license", creator: "Jane", license: "CC BY 2.0", title: "The Roof" });
    expect(p.evidence).toContain("flickr.com/photos/jane/1");
    expect(ImageRow.safeParse({ ...row, ...p }).success).toBe(true);
    expect(() => openverseProvenance({ ...rec, license: "by-nd" }, today)).toThrow(/licence/);
    expect(() => openverseProvenance({ ...rec, license: "by-nc" }, today)).toThrow(/licence/);
  });
});
