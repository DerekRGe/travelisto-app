import { describe, expect, it } from "vitest";
import { Place, TransportLeg } from "./schema";

const leg = {
  id: "test-leg",
  status: "chosen",
  kind: "hsr",
  travelers: "all",
  date: "2026-11-13",
  from_city: "northgate",
  to_city: "westfield",
};

describe("content validation", () => {
  it("rejects calendar-shaped strings that are not real dates", () => {
    expect(TransportLeg.safeParse({ ...leg, date: "2026-99-99" }).success).toBe(false);
    expect(TransportLeg.safeParse({ ...leg, date: "2026-02-30" }).success).toBe(false);
  });

  it("rejects impossible coordinates", () => {
    expect(Place.safeParse({ id: "bad", city: "northgate", kind: "sight", name_en: "Bad", lat: 95, lng: 116 }).success).toBe(false);
    expect(Place.safeParse({ id: "bad", city: "northgate", kind: "sight", name_en: "Bad", lat: 39, lng: 181 }).success).toBe(false);
  });

  it("accepts real dates, times, and WGS-84 coordinates", () => {
    expect(TransportLeg.safeParse({ ...leg, depart_time: "23:59", from_lat: 39.9, from_lng: 116.4 }).success).toBe(true);
  });
});

describe("change set timing fields (src/shared/proposals.ts)", () => {
  const base = { id: "2026-11-25-01", date: "2026-11-25", title: "x" };
  it("keeps published as an instant and closes as a date or an instant; YAML Dates are converted", async () => {
    const { ChangesetFrontMatter } = await import("./schema");
    const r = ChangesetFrontMatter.parse({ ...base, published: new Date("2026-11-25T02:00:00Z"), closes: new Date("2026-11-28T00:00:00Z"), about_date: "2026-11-26" });
    expect(r).toMatchObject({ published: "2026-11-25T02:00:00.000Z", closes: "2026-11-28", about_date: "2026-11-26" });
    expect(ChangesetFrontMatter.parse({ ...base, closes: "2026-11-28T18:00:00+08:00" }).closes).toBe("2026-11-28T18:00:00+08:00");
    expect(ChangesetFrontMatter.safeParse({ ...base, published: "tomorrow" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, published: "2026-11-25T10:00" }).success).toBe(false); // needs a zone
  });
});

describe("the owner's decision (roadmap 5.8): decider, changes, look", () => {
  const base = { id: "2026-11-25-01", date: "2026-11-25", title: "x" };
  it("accepts decider owner with structured changes and a suggested look (a whole theme or a gallery id)", async () => {
    const { ChangesetFrontMatter } = await import("./schema");
    const { NEUTRAL_THEME } = await import("./theme-presets");
    const changes = [{ target: "h-1", field: "nights", to: "3" }, { target: "/itinerary/2027-02-09", field: "overnight", from: "h-1", to: "h-2" }];
    expect(ChangesetFrontMatter.parse({ ...base, decider: "owner", changes, look: NEUTRAL_THEME })).toMatchObject({ decider: "owner", changes, look: NEUTRAL_THEME });
    expect(ChangesetFrontMatter.parse({ ...base, decider: "owner", look: "harbour-blue" }).look).toBe("harbour-blue");
    expect(ChangesetFrontMatter.parse({ ...base, decider: "group" }).decider).toBe("group");
  });
  it("refuses an unknown decider, a look that fails the theme schema, a look or options on the wrong decider, and stray change keys", async () => {
    const { ChangesetFrontMatter } = await import("./schema");
    const { NEUTRAL_THEME } = await import("./theme-presets");
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "admin" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", look: { ...NEUTRAL_THEME, headingFont: "Comic" } }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", look: "Not An Id" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, look: NEUTRAL_THEME }).success).toBe(false);
    const options = [{ id: "a", title: "A" }, { id: "b", title: "B" }];
    // An owner's pick (the kickoff's route sketches): options with decider: owner are allowed, but never with a look.
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", options }).success).toBe(true);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", look: NEUTRAL_THEME, options }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", changes: [{ target: "h-1", field: "nights", to: "3", note: "x" }] }).success).toBe(false);
  });
  it("a suggested icon (roadmap 5.13): a stored icon's id, the owner's decision, with or without a look, never with options", async () => {
    const { ChangesetFrontMatter } = await import("./schema");
    expect(ChangesetFrontMatter.parse({ ...base, decider: "owner", icon: "0123456789ab" }).icon).toBe("0123456789ab");
    expect(ChangesetFrontMatter.parse({ ...base, decider: "owner", icon: "0123456789ab", look: "harbour-blue" })).toMatchObject({ icon: "0123456789ab", look: "harbour-blue" });
    expect(ChangesetFrontMatter.safeParse({ ...base, icon: "0123456789ab" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "group", icon: "0123456789ab" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", icon: "../other-trip" }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", icon: "0123456789AB" }).success).toBe(false);
    const options = [{ id: "a", title: "A" }, { id: "b", title: "B" }];
    expect(ChangesetFrontMatter.safeParse({ ...base, decider: "owner", icon: "0123456789ab", options }).success).toBe(false);
    expect(ChangesetFrontMatter.safeParse({ ...base, icon: "0123456789ab", options }).success).toBe(false);
  });
});

describe("where an item came from (source_type, source_url)", () => {
  const shop = { id: "sh-x", status: "suggested", city: "eastport", name_en: "X", kind: "store", lat: 31, lng: 121 };
  it("accepts a typed source with an http(s) link, or none", async () => {
    const { Shop, Experience } = await import("./schema");
    expect(Shop.safeParse({ ...shop, source_type: "tiktok", source_url: "https://vt.tiktok.com/ZS1/" }).success).toBe(true);
    expect(Shop.safeParse({ ...shop, source_type: "idea" }).success).toBe(true);
    expect(Shop.safeParse(shop).success).toBe(true);
    expect(Experience.safeParse({ id: "e-x", status: "suggested", city: "northgate", kind: "sight", name_en: "X", source_type: "official" }).success).toBe(true);
  });
  it("rejects an unknown type and a link that isn't http(s)", async () => {
    const { Shop } = await import("./schema");
    expect(Shop.safeParse({ ...shop, source_type: "facebook" }).success).toBe(false);
    expect(Shop.safeParse({ ...shop, source_type: "blog", source_url: "javascript:alert(1)" }).success).toBe(false);
    expect(Shop.safeParse({ ...shop, source_type: "blog", source_url: "tiktok.com/x" }).success).toBe(false);
    expect(Shop.safeParse({ ...shop, added_on: "2026-11-14" }).success).toBe(true);
    expect(Shop.safeParse({ ...shop, added_on: "14 Nov" }).success).toBe(false);
  });
  it("keeps both fields out of the family copy", async () => {
    const { FamilyRestaurant, FamilyExperience, FamilyShop } = await import("./schema");
    for (const F of [FamilyRestaurant, FamilyExperience, FamilyShop]) {
      expect(Object.keys(F.shape)).not.toContain("source_type");
      expect(Object.keys(F.shape)).not.toContain("source_url");
      expect(Object.keys(F.shape)).not.toContain("added_on");
    }
  });
});
