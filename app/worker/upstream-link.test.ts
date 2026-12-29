/** The "Report this upstream" link on a feedback issue (roadmap O.21): pure, so tested here without a Worker. */
import { describe, expect, it } from "vitest";
import type { FeedbackContext } from "../src/shared/feedback";
import { issueFor, upstreamUrl } from "./feedback-issue";
import { DEFAULT_UPSTREAM_REPO, upstreamRepo } from "./upstream";

const context: FeedbackContext = {
  area: "trip",
  route: "/destinations/:id",
  page: "Stay",
  version: "a1b2c3d4",
  lang: "en",
  role: "traveler",
  device: "phone",
  browser: "Safari 18",
  width: 390,
  online: true,
  at: "2027-01-01T10:00:00Z",
};
const report = (text = "The map pin is wrong") => ({ id: "fb_abc12345", accountId: "acct_1", kind: "problem" as const, text, context });
const link = { issuesRepo: "someone/their-trips", upstream: "owner-x/engine-y", version: "1.2.0" };

describe("upstreamUrl", () => {
  it("is a prefilled engine-bug form carrying the version and the page, and nothing else", () => {
    const url = new URL(upstreamUrl(link, "/destinations/:id") ?? "");
    expect(url.origin + url.pathname).toBe("https://github.com/owner-x/engine-y/issues/new");
    expect([...url.searchParams.keys()].sort()).toEqual(["page", "template", "version"]);
    expect(url.searchParams.get("version")).toBe("1.2.0");
    expect(url.searchParams.get("page")).toBe("/destinations/:id");
  });
  it("leaves the page out when it is not a route pattern: a concrete address with an id could name a record", () => {
    for (const route of ["/documents/d4f9", "/destinations/paris-2", "/a/b/c/d/e/f", "/Upper", "/x//y"]) {
      expect(upstreamUrl(link, route), route).toBe("https://github.com/owner-x/engine-y/issues/new?template=engine-bug.yml&version=1.2.0");
    }
    for (const route of ["/", "/*", "/hotels", "/itinerary/:date", "/plan/edit/*", "/admin/catalogue"]) {
      expect(new URL(upstreamUrl(link, route) ?? "").searchParams.get("page"), route).toBe(route);
    }
  });
  it("leaves the page out when the person sent none", () => {
    expect(upstreamUrl(link)).toBe("https://github.com/owner-x/engine-y/issues/new?template=engine-bug.yml&version=1.2.0");
  });
  it("is none when the issues already go to the upstream (in any letter case) or the link is off", () => {
    expect(upstreamUrl({ issuesRepo: "Owner-X/Engine-Y", upstream: "owner-x/engine-y", version: "1.2.0" })).toBeNull();
    expect(upstreamUrl({ issuesRepo: "someone/their-trips", upstream: null, version: "1.2.0" })).toBeNull();
  });
});

describe("issueFor with an upstream", () => {
  it("carries the release, not the build id, and ends with the link before the marker, and the link holds none of what the person typed", () => {
    const { body } = issueFor(report("Secret words, ask jo@example.com"), link);
    const line = body.split("\n").find((l) => l.startsWith("[Report this upstream]")) ?? "";
    expect(line).toContain("https://github.com/owner-x/engine-y/issues/new?template=engine-bug.yml&version=1.2.0&page=%2Fdestinations%2F%3Aid");
    expect(line).not.toMatch(/Secret|jo@|acct_1/);
    expect(body.indexOf(line)).toBeLessThan(body.indexOf("<!-- trip-engine-feedback:"));
    expect(body.trimEnd().endsWith("-->")).toBe(true);
  });
  it("is unchanged when there is no link to make", () => {
    const plain = issueFor(report()).body;
    expect(plain).not.toContain("Report this upstream");
    expect(issueFor(report(), { issuesRepo: "owner-x/engine-y", upstream: "owner-x/engine-y", version: "1.2.0" }).body).toBe(plain);
    expect(issueFor(report(), { issuesRepo: "someone/their-trips", upstream: null, version: "1.2.0" }).body).toBe(plain);
  });
});

describe("upstreamRepo", () => {
  it("defaults to the public upstream, takes a repository name, and is null for off", () => {
    expect(upstreamRepo({})).toBe(DEFAULT_UPSTREAM_REPO);
    expect(upstreamRepo({ UPSTREAM_REPO: " a/b " })).toBe("a/b");
    expect(upstreamRepo({ UPSTREAM_REPO: "OFF" })).toBeNull();
    expect(upstreamRepo({ UPSTREAM_REPO: "not a repo" })).toBe(DEFAULT_UPSTREAM_REPO);
  });
});
