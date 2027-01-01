import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { hashId, safeDecode } from "./safe-decode";

describe("safeDecode", () => {
  it("decodes valid escapes", () => {
    expect(safeDecode("a%20b")).toBe("a b");
    expect(safeDecode("%E5%A4%A9%E5%9D%9B")).toBe("天坛");
    expect(safeDecode("plain")).toBe("plain");
  });
  it("returns null instead of throwing on malformed escapes", () => {
    for (const bad of ["%", "%E0%A4%A", "%zz", "100%", "%C0%AF"]) expect(safeDecode(bad), bad).toBeNull();
  });
});

describe("hashId", () => {
  it("strips the # and decodes", () => {
    expect(hashId("#pl-lakeside")).toBe("pl-lakeside");
    expect(hashId("#a%20b")).toBe("a b");
    expect(hashId("")).toBe("");
    expect(hashId("#")).toBe("");
  });
  it("treats a malformed fragment as absent", () => {
    expect(hashId("#%")).toBe("");
    expect(hashId("#%E0%A4%A")).toBe("");
  });
});

/**
 * The addresses the browser suite used to visit one by one (e2e/routes.spec.ts, until roadmap T.3). Each page reads its address through
 * `hashId` or `safeDecode`, so the proof is here: the helpers answer "nothing" for every one of them, and no page decodes on its own.
 */
describe("a malformed address", () => {
  it.each(["/food#%", "/food#%E0%A4%A", "/transport#%", "/backlog#%", "/approvals#%", "/hotels#%"])("%s: the fragment counts as absent", (address) => {
    expect(hashId(address.slice(address.indexOf("#")))).toBe("");
  });
  it.each(["/destinations/%", "/destinations/%E0%A4%A", "/itinerary/%", "/%"])("%s: the path names nothing", (address) => {
    expect(safeDecode(address)).toBeNull();
    expect(safeDecode(address.split("/").at(-1)!)).toBeNull();
  });

  it("is decoded by the safe helper only: no page calls decodeURIComponent on its own", () => {
    const src = join(import.meta.dirname, "..");
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
    const callers = files(src)
      .filter((f) => readFileSync(f, "utf8").includes("decodeURIComponent("))
      .map((f) => relative(src, f).split("\\").join("/"))
      .sort();
    // lib/track.ts and pages/SharePage.tsx decode inside their own try (a page address for the usage log; a shared file's name).
    // Anything else: use safeDecode or hashId from shared/safe-decode.ts, which never throw.
    expect(callers).toEqual(["lib/track.ts", "pages/SharePage.tsx", "shared/safe-decode.ts"]);
  });
});
