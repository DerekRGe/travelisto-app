import { describe, expect, it } from "vitest";
import { profile as enProfile } from "../i18n/en/profile";
import { profile as esProfile } from "../i18n/es-MX/profile";
import { readProfile, storedProfile, TripProfileFieldsSchema } from "./trip-profile";
import { setupFieldErrors } from "./trip-setup";
import { DEFAULT_SOURCE_KINDS, normaliseSourceUrl, SOURCE_KINDS, sourceKindOfItem, sourceName, SOURCES_MAX, TripSourceSchema, type SourceUrlProblem } from "./trip-sources";

const url = (raw: string) => {
  const r = normaliseSourceUrl(raw);
  return r.ok ? r.url : r.code;
};
const errorsOf = (sources: unknown) => {
  const r = TripProfileFieldsSchema.safeParse({ sources });
  return r.success ? {} : setupFieldErrors(r.error);
};

describe("a source's address", () => {
  it("is stored as https, with a lower-case host, no fragment and no slash at the end", () => {
    expect(url("example.org")).toBe("https://example.org");
    expect(url("  Example.ORG/Eat/  ")).toBe("https://example.org/Eat");
    expect(url("http://www.example.org/whats-on/")).toBe("https://www.example.org/whats-on");
    expect(url("https://example.org/guide?city=lisbon#top")).toBe("https://example.org/guide?city=lisbon");
    expect(url("https://example.org/")).toBe("https://example.org");
    expect(url("https://example.org.")).toBe("https://example.org");
    expect(url("https://example.org:443/eat")).toBe("https://example.org/eat");
  });

  it("stays the same when it is normalised again", () => {
    for (const raw of ["example.org", "Example.org/Eat/", "example.org/?q=1", "https://example.org/a b", "bücher.example.org/café"]) {
      const once = normaliseSourceUrl(raw);
      expect(normaliseSourceUrl(once.ok ? once.url : raw)).toEqual(once);
    }
  });

  it("is refused when it is not a public website", () => {
    const refused: [string, SourceUrlProblem][] = [
      ["", "required"],
      ["   ", "required"],
      [`example.org/${"a".repeat(300)}`, "too_long"],
      ["ftp://example.org/files", "source_https"],
      ["javascript:alert(1)", "source_https"],
      ["mailto:someone@example.org", "source_https"],
      ["file:///etc/hosts", "source_https"],
      ["https://user:secret@example.org", "source_credentials"],
      ["https://user@example.org", "source_credentials"],
      ["localhost", "source_private"],
      ["http://localhost:8787/x", "source_private"],
      ["intranet", "source_private"],
      ["printer.local", "source_private"],
      ["wiki.corp.internal/guide", "source_private"],
      ["example.test", "source_private"],
      ["127.0.0.1", "source_private"],
      ["https://10.0.0.8/admin", "source_private"],
      ["192.168.1.1", "source_private"],
      ["169.254.169.254/latest/meta-data", "source_private"],
      ["2130706433", "source_private"],
      ["0x7f000001", "source_private"],
      ["https://[::1]/", "source_private"],
      ["https://[fd00::1]/", "source_private"],
      ["example.org:8080/eat", "source_private"],
      ["not a site", "source_url"],
      ["<script>", "source_url"],
      ["https://", "source_url"],
      ["exa_mple.org", "source_url"],
      ["example.123", "source_url"],
    ];
    for (const [raw, code] of refused) expect(url(raw), raw).toBe(code);
  });

  it("every refusal has words in every language", () => {
    const codes: SourceUrlProblem[] = ["required", "too_long", "source_url", "source_https", "source_credentials", "source_private"];
    for (const words of [enProfile, esProfile]) for (const c of [...codes, "duplicate", "too_many"]) expect(words.errors[c], c).toBeTruthy();
    for (const k of SOURCE_KINDS) {
      expect(enProfile.sources.kinds[k]).toBeTruthy();
      expect(esProfile.sources.kinds[k]).toBeTruthy();
    }
  });

  it("is named by its label, else by its host and section", () => {
    expect(sourceName({ url: "https://www.example.org/eat", label: null })).toBe("example.org/eat");
    expect(sourceName({ url: "https://example.org", label: null })).toBe("example.org");
    expect(sourceName({ url: "https://example.org", label: "The city guide" })).toBe("The city guide");
  });
});

describe("a trip's sources", () => {
  it("a new source is good for everything but hotels, and its kinds keep the lists' order", () => {
    expect(TripSourceSchema.parse({ url: "example.org" })).toEqual({ url: "https://example.org", label: null, kinds: [...DEFAULT_SOURCE_KINDS] });
    expect(DEFAULT_SOURCE_KINDS).toEqual(["food", "things", "shops"]);
    expect(TripSourceSchema.parse({ url: "example.org", label: "  Listings  ", kinds: ["hotels", "food", "food"] })).toEqual({ url: "https://example.org", label: "Listings", kinds: ["food", "hotels"] });
    expect(TripSourceSchema.parse({ url: "example.org", label: "   " }).label).toBeNull();
  });

  it("names the field that is wrong", () => {
    expect(errorsOf([{ url: "ftp://example.org" }])).toEqual({ "sources.0.url": "source_https" });
    expect(errorsOf([{ url: "example.org" }, { url: "10.1.1.1" }])).toEqual({ "sources.1.url": "source_private" });
    expect(errorsOf([{ url: "example.org", kinds: [] }])).toEqual({ "sources.0.kinds": "required" });
    expect(errorsOf([{ url: "example.org", kinds: ["museums"] }])).toEqual({ "sources.0.kinds.0": "invalid_value" });
    expect(errorsOf([{ url: "example.org", label: "<b>" }])).toEqual({ "sources.0.label": "characters" });
    expect(errorsOf([{ url: "example.org", label: "x".repeat(61) }])).toEqual({ "sources.0.label": "too_long" });
    expect(Object.keys(errorsOf([{ url: "example.org", token: "x" }]))).toEqual(["sources.0"]);
  });

  it("holds an address once, however it was typed, and at most the cap", () => {
    expect(errorsOf([{ url: "example.org/eat" }, { url: "HTTP://Example.org/eat/" }])).toEqual({ "sources.1.url": "duplicate" });
    const many = Array.from({ length: SOURCES_MAX + 1 }, (_, i) => ({ url: `example.org/s${i}` }));
    expect(errorsOf(many)).toEqual({ sources: "too_many" });
    expect(errorsOf(many.slice(0, SOURCES_MAX))).toEqual({});
  });

  it("a profile stored before sources existed reads as one with none", () => {
    const stored = { ...TripProfileFieldsSchema.parse({}), version: 1, updatedAt: "2026-11-24T00:00:00.000Z", updatedBy: "acct-1" } as Record<string, unknown>;
    delete stored.sources;
    expect(readProfile(JSON.stringify(stored))?.sources).toEqual([]);
  });

  it("a profile with no sites is stored exactly as before sources existed, so an older Worker still reads it", () => {
    const none = { ...TripProfileFieldsSchema.parse({}), version: 1 as const, updatedAt: "2026-12-03T00:00:00.000Z", updatedBy: "acct-1" };
    expect(JSON.parse(storedProfile(none))).not.toHaveProperty("sources");
    expect(readProfile(storedProfile(none))).toEqual(none);
    const some = { ...none, sources: [{ url: "https://example.org", label: null, kinds: ["food" as const] }] };
    expect(JSON.parse(storedProfile(some)).sources).toEqual(some.sources);
    expect(readProfile(storedProfile(some))).toEqual(some);
  });

  it("knows which Explore list a plan item belongs to", () => {
    expect(sourceKindOfItem("restaurant")).toBe("food");
    expect(sourceKindOfItem("experience")).toBe("things");
    expect(sourceKindOfItem("shop")).toBe("shops");
    expect(sourceKindOfItem("hotel")).toBe("hotels");
    expect(sourceKindOfItem("transport")).toBeUndefined();
  });
});
