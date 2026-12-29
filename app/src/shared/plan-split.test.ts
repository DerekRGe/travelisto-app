import { describe, expect, it } from "vitest";
import { mergePrivate, mergePrivatePages, PRIVATE_FIELDS, splitPlan } from "./plan-split";
import type { ContentBundle, Page } from "./schema";

const page = (slug: string, group: string, html = `<p>${slug}</p>`): Page => ({ slug, group, title: slug, section: "trip", path: `${slug}.md`, order: 0, html, headings: [], tasks: [] });
const meta = ({ html: _h, headings: _hd, tasks: _t, ...m }: Page) => m;

const pages = [page("overview", "home", "<p>public</p>"), page("bookings/log", "bookings"), page("budget/summary", "budget"), page("food/guide", "food")];
const bundle = {
  generatedAt: "2026-10-05T00:00:00Z",
  trip: { start: "2026-11-08", end: "2026-11-21", travelers: [], overviewHtml: "<p>public</p>" },
  destinations: [],
  hotels: [{ id: "bj-a", name_en: "A", est_local_night: "900", booking_url: "https://trip.com/a", source_url: "https://x" }],
  restaurants: [{ id: "bj-r", name_en: "R", price_local_pp: "120" }],
  shopping: [],
  experiences: [{ id: "bj-x", name_en: "X", price_local_pp: "" }],
  transport: [{ id: "tr-1", price_local_pp: "515" }],
  places: [],
  days: [],
  changesets: [],
  budget: { rows: [{ item: "Hotels", est_local: "13100" }], summaryHtml: "<p>A$3,994</p>" },
  pages: pages.map(meta),
} as unknown as ContentBundle;

describe("splitPlan", () => {
  const full = { ...page("overview", "home", "<p>public</p><p>A$3,994 pp</p>") };
  const s = splitPlan(bundle, pages, [full]);
  const pub = JSON.stringify(s.bundle) + JSON.stringify(s.pages);

  it("keeps prices, booking links, budget and private pages out of the public part", () => {
    expect(Object.values(PRIVATE_FIELDS).flat()).not.toHaveLength(0);
    for (const f of Object.values(PRIVATE_FIELDS).flat()) expect(pub).not.toContain(`"${f}"`);
    expect(pub).not.toContain("13100");
    expect(pub).not.toContain("3,994");
    expect(pub).not.toContain("bookings/log");
    expect(pub).not.toContain("budget/summary");
    expect(s.bundle.hotels[0]).toMatchObject({ id: "bj-a", source_url: "https://x" });
  });

  it("puts all of it in the private part", () => {
    expect(s.private.fields).toEqual({ "bj-a": { est_local_night: "900", booking_url: "https://trip.com/a" }, "bj-r": { price_local_pp: "120" }, "tr-1": { price_local_pp: "515" } });
    expect(s.private.budget.rows).toHaveLength(1);
    expect(s.private.pages.map((p) => p.slug)).toEqual(["bookings/log", "budget/summary", "overview"]);
    expect(s.private.overviewHtml).toContain("3,994");
  });

  it("merges back to exactly what travelers had", () => {
    const merged = mergePrivate(s.bundle, s.private);
    expect(merged.hotels).toEqual(bundle.hotels);
    expect(merged.restaurants).toEqual(bundle.restaurants);
    expect(merged.transport).toEqual(bundle.transport);
    expect(merged.budget).toEqual(bundle.budget);
    expect(merged.pages.map((p) => p.slug).sort()).toEqual(bundle.pages.map((p) => p.slug).sort());
    expect(merged.trip.overviewHtml).toContain("3,994");
    const mergedPages = mergePrivatePages(s.pages, s.private);
    expect(mergedPages.find((p) => p.slug === "overview")?.html).toContain("3,994");
    expect(mergedPages.map((p) => p.slug).sort()).toEqual(pages.map((p) => p.slug).sort());
  });

  it("leaves the public part alone without a private part (family)", () => {
    expect(mergePrivate(s.bundle, null)).toBe(s.bundle);
    expect(mergePrivatePages(s.pages, null)).toBe(s.pages);
  });
});
