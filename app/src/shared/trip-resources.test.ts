import { describe, expect, it } from "vitest";
import { fileNameProblem, isWebUrl, ResourceLinkSchema } from "./trip-resources";
import { setupFieldErrors, TripSetupSchema } from "./trip-setup";

describe("a trip's resources (roadmap 5.6)", () => {
  it("takes http and https addresses only, with a host and no credentials", () => {
    for (const ok of ["https://video.example.test/playlist?list=abc", "http://blog.example.test/post/1"]) expect(isWebUrl(ok), ok).toBe(true);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://files.example.test/a", "file:///etc/passwd", "https://user:pw@example.test/", "example.test/no-scheme", ""]) expect(isWebUrl(bad), bad).toBe(false);
  });

  it("checks a link's address, title and note, and reads an empty note as none", () => {
    expect(ResourceLinkSchema.parse({ url: " https://blog.example.test/a ", note: "  " })).toEqual({ url: "https://blog.example.test/a", title: null, note: null });
    expect(ResourceLinkSchema.safeParse({ url: "javascript:alert(1)" }).success).toBe(false);
    expect(ResourceLinkSchema.safeParse({ url: "https://a.example.test", note: "<b>x</b>" }).success).toBe(false);
    expect(ResourceLinkSchema.safeParse({ url: "https://a.example.test", extra: 1 }).success).toBe(false);
  });

  it("the setup form takes up to 20 links and names a bad one", () => {
    const base = { name: "Ridge Walk", address: "ridge-walk", where: { country: "Portugal" }, when: { kind: "dates", start: "2027-05-01", end: "2027-05-10" }, timeZone: "UTC", currency: "EUR", languages: ["en"], pace: "balanced", budget: "moderate" };
    const r = TripSetupSchema.safeParse({ ...base, resources: [{ url: "https://a.example.test" }, { url: "ftp://b.example.test" }] });
    expect(r.success).toBe(false);
    if (r.success) throw new Error("a link that is not https should have been refused");
    expect(setupFieldErrors(r.error)).toEqual({ "resources.1.url": "url" });
    const many = Array.from({ length: 21 }, (_, i) => ({ url: `https://a.example.test/${i}` }));
    const m = TripSetupSchema.safeParse({ ...base, resources: many });
    expect(m.success ? {} : setupFieldErrors(m.error)).toEqual({ resources: "too_many" });
    expect(TripSetupSchema.parse(base).resources).toEqual([]);
  });

  it("wants a file name of 200 characters at most with no control characters", () => {
    expect(fileNameProblem("plan.xlsx")).toBeNull();
    expect(fileNameProblem(" ")).toBe("required");
    expect(fileNameProblem("a".repeat(201))).toBe("too_long");
    expect(fileNameProblem("a\u0000b")).toBe("characters");
  });
});
