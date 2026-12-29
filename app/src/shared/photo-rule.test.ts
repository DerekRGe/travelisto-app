import { describe, expect, it } from "vitest";
import { photoRuleOf, photoRuleProblems, ruleAllows } from "./photo-rule";
import { CatalogPhotoInput } from "./catalogue";
import { ImageRow } from "./schema";

const UPLOADED = { id: "x", file: "fedcba987654", permission: "uploaded", uploaded_by: "acc_blair", checked_on: "2026-12-08" } as const;

describe("the setting", () => {
  it("is open unless it says credited", () => {
    expect(photoRuleOf(undefined)).toBe("open");
    expect(photoRuleOf("")).toBe("open");
    expect(photoRuleOf("Credited ")).toBe("open");
    expect(photoRuleOf("credited")).toBe("credited");
    expect(photoRuleOf(" credited ")).toBe("credited");
  });
});

describe("each basis under each setting", () => {
  const cases: [string, boolean, boolean][] = [
    // permission, under open, under credited
    ["uploaded", true, true],
    ["open-license", true, true],
    ["public-domain", true, true],
    ["credited", false, true],
    ["permission-granted", false, true],
    ["unresolved", false, true],
  ];
  it.each(cases)("%s: open %s, credited %s", (permission, underOpen, underCredited) => {
    expect(ruleAllows(permission, "open")).toBe(underOpen);
    expect(ruleAllows(permission, "credited")).toBe(underCredited);
    expect(photoRuleProblems({ file: "0123456789ab", permission, credit: "Photo: A" }, "open").length === 0).toBe(underOpen);
    expect(photoRuleProblems({ file: "0123456789ab", permission, credit: "Photo: A" }, "credited")).toEqual([]);
  });

  it("an openly licensed photo needs its credit under open", () => {
    expect(photoRuleProblems({ file: "0123456789ab", permission: "open-license" }, "open")[0]).toMatch(/^credit:/);
  });

  it("a stored record kept as it is (same file and basis) is never refused; a new file or basis is a new photo", () => {
    const stored = { file: "0123456789ab", permission: "credited" };
    expect(photoRuleProblems({ ...stored, credit: "corrected" }, "open", stored)).toEqual([]);
    expect(photoRuleProblems({ ...stored, file: "111111111111" }, "open", stored)).toHaveLength(1);
    expect(photoRuleProblems({ ...stored, permission: "permission-granted" }, "open", stored)).toHaveLength(1);
  });
});

describe("an uploaded photo's record", () => {
  it("needs who uploaded it and the day, and claims no licence", () => {
    expect(ImageRow.safeParse(UPLOADED).success).toBe(true);
    expect(ImageRow.safeParse({ ...UPLOADED, uploaded_by: undefined }).success).toBe(false);
    expect(ImageRow.safeParse({ ...UPLOADED, checked_on: "2026-02-30" }).success).toBe(false);
    expect(ImageRow.safeParse({ ...UPLOADED, license: "CC BY 4.0" }).success).toBe(false);
  });

  it("only an upload names its uploader", () => {
    expect(ImageRow.safeParse({ id: "x", file: "0123456789ab", credit: "Photo: Example Guide", source_url: "https://example.test/p", permission: "credited", checked_on: "2026-12-03", uploaded_by: "acc_blair" }).success).toBe(false);
  });

  it("never goes into the shared catalogue", () => {
    const { id: _id, ...record } = UPLOADED;
    expect(CatalogPhotoInput.safeParse(record).success).toBe(false);
  });
});
