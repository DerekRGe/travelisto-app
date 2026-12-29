// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { FeedbackContextSchema } from "@/shared/feedback";
import { browserOf, deviceOf, gatherContext, routePattern } from "./feedback-context";

describe("routePattern", () => {
  it("puts each parameter's name back for its value, never the address", () => {
    expect(routePattern("/destinations/paris", { city: "paris" })).toBe("/destinations/:city");
    expect(routePattern("/itinerary/2027-02-08", { date: "2027-02-08" })).toBe("/itinerary/:date");
    expect(routePattern("/plan/edit/a/b", { "*": "a/b" })).toBe("/plan/edit/*");
    expect(routePattern("/food/", {})).toBe("/food");
    expect(routePattern("/", {})).toBe("/");
  });
  it("falls back to a catch-all for an address that is not a pattern", () => {
    expect(routePattern("/a b/ü", {})).toBe("/*");
  });
});

describe("browserOf and deviceOf", () => {
  it("name the browser and its major version, and nothing else of the user agent", () => {
    expect(browserOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Chrome 131");
    expect(browserOf("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")).toBe("Safari 17");
    expect(browserOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Edge 131");
    expect(browserOf("Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0")).toBe("Firefox 121");
    expect(browserOf("something else")).toBe("Browser");
  });
  it("is phone under 640 px, tablet for a touch screen under 1100, else computer", () => {
    expect(deviceOf(390, true)).toBe("phone");
    expect(deviceOf(820, true)).toBe("tablet");
    expect(deviceOf(820, false)).toBe("computer");
    expect(deviceOf(1440, true)).toBe("computer");
  });
});

describe("gatherContext", () => {
  it("is a context the Worker's schema accepts, holds only the facts the form lists, and drops the page for the general option", () => {
    const full = gatherContext({ area: "trip", route: "/hotels", page: "Hotels", item: "ht-1", role: "traveler", lang: "en" }, new Date("2026-11-28T10:00:00Z"));
    expect(FeedbackContextSchema.safeParse(full).success).toBe(true);
    expect(Object.keys(full).sort()).toEqual(["area", "at", "browser", "device", "item", "lang", "online", "page", "role", "route", "version", "width"]);
    expect(full.at).toBe("2026-11-28T10:00:00.000Z");
    const general = gatherContext({ area: "portal", role: "none", lang: "en" });
    expect(FeedbackContextSchema.safeParse(general).success).toBe(true);
    expect(general).not.toHaveProperty("route");
    expect(JSON.stringify(full)).not.toMatch(/@|https?:/);
  });
});
