// @vitest-environment jsdom
/**
 * Explore options added by hand since the last publish are in the plan a traveler reads (src/shared/explore-added.ts): `useContent`
 * joins the published plan with the people layer's `explore_added`, so the Explore lists, the map and search show them with no publish.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const people = { current: {} as Record<string, unknown> };
vi.mock("./people", () => ({ useOptionalPeople: () => people.current, usePeople: () => people.current }));

const added = [
  { id: "corner-noodles", kind: "restaurant", details_coming: true, item: { id: "corner-noodles", status: "suggested", name_en: "Corner Noodles", city: "lisbon", tier: "local", suggested_by: "acct-blair" } },
  // Published since, and still waiting for its details: it only carries its mark.
  { id: "old-diner", kind: "restaurant", details_coming: true },
];
const published = {
  generatedAt: "2026-10-12T00:00:00.000Z",
  commit: "v1",
  trip: { start: "2026-11-08", end: "2026-11-21", travelers: ["Alex", "Blair"], overviewHtml: "" },
  destinations: [],
  hotels: [],
  restaurants: [{ id: "old-diner", status: "chosen", name_en: "Old Diner", city: "lisbon", tier: "local" }],
  shopping: [],
  experiences: [],
  transport: [],
  places: [],
  images: {},
  days: [],
  changesets: [],
  budget: { rows: [], summaryHtml: "" },
  pages: [],
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls: string[] = [];
/** What the Worker serves as the plan: a test replaces it to stand for a publish. */
let served: typeof published = published;

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  served = published;
  people.current = {
    isTraveler: true,
    isFamily: false,
    me: { email: "alex@example.com" },
    viewer: { email: "alex@example.com", role: "traveler" },
    connection: "online",
    accountConfirmed: true,
    state: { bookings: [], people: { "acct-blair": { name: "Blair" } }, explore_added: added },
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL(String(input), window.location.origin).pathname;
    calls.push(path);
    if (path === "/content/content.json" || path === "/content/family.json") return json(served);
    if (path === "/content/pages.json") return json([]);
    if (path === "/api/plan/private") return json({ generatedAt: served.generatedAt, budget: { rows: [], summaryHtml: "" }, pages: [], fields: {} });
    return new Response("", { status: 404 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("useContent with options added by hand", () => {
  it("lists each at the end of its own kind, the person who added it shown by name, with no publish and no second read of the plan", async () => {
    const { useContent } = await import("./content");
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner", "corner-noodles"]));
    expect(result.current.data?.restaurants[1]).toMatchObject({ name_en: "Corner Noodles", suggested_by: "Blair" });
    expect(calls.filter((p) => p === "/content/content.json")).toHaveLength(1);
  });

  it("follows the people layer: when a publish has folded the option in, the list comes from the plan alone", async () => {
    const { useContent } = await import("./content");
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.data?.restaurants).toHaveLength(2));
    people.current = { ...people.current, state: { bookings: [], explore_added: [] } };
    rerender();
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner"]);
  });

  it("a publish folds the option in: it stays in its list while this page still holds the older plan, then comes from the plan, once", async () => {
    const { useContent, reloadPlan } = await import("./content");
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner", "corner-noodles"]));
    // /api/state after the publish: the option is the plan's now, and the plan was published later than the copy on this page.
    const publishedAt = "2026-10-13T08:00:00.000Z";
    people.current = { ...people.current, state: { bookings: [], people: { "acct-blair": { name: "Blair" } }, explore_added: [{ id: "old-diner", kind: "restaurant", details_coming: true }], plan_published_at: publishedAt } };
    rerender();
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner", "corner-noodles"]);
    // The same again (another sync, an old copy of the plan still served): still there, still once.
    people.current = { ...people.current, state: { ...(people.current.state as object), explore_added: [] } };
    rerender();
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner", "corner-noodles"]);
    // The published plan arrives, the row filled in: the list is the plan's, with no second copy.
    served = { ...published, generatedAt: publishedAt, restaurants: [...published.restaurants, { id: "corner-noodles", status: "suggested", name_en: "Corner Noodles", city: "lisbon", tier: "street-food" }] };
    reloadPlan();
    await waitFor(() => expect(result.current.data?.generatedAt).toBe(publishedAt));
    expect(result.current.data?.restaurants.map((r) => [r.id, r.tier])).toEqual([
      ["old-diner", "local"],
      ["corner-noodles", "street-food"],
    ]);
  });

  it("an option that leaves the list with no publish (turned down) leaves at once, and one kept through a publish that did not carry it leaves with that plan", async () => {
    const { useContent, reloadPlan } = await import("./content");
    people.current = { ...people.current, state: { ...(people.current.state as object), plan_published_at: published.generatedAt } };
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.data?.restaurants).toHaveLength(2));
    people.current = { ...people.current, state: { ...(people.current.state as object), explore_added: [] } };
    rerender();
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner"]);
    // Back in the list, then turned down just as someone publishes: kept while the page's plan is the older one, gone with the new one.
    const publishedAt = "2026-10-13T08:00:00.000Z";
    people.current = { ...people.current, state: { ...(people.current.state as object), explore_added: added } };
    rerender();
    people.current = { ...people.current, state: { ...(people.current.state as object), explore_added: [], plan_published_at: publishedAt } };
    rerender();
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner", "corner-noodles"]);
    served = { ...published, generatedAt: publishedAt };
    reloadPlan();
    await waitFor(() => expect(result.current.data?.generatedAt).toBe(publishedAt));
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner"]);
  });

  it("a follower's plan is the published one, whatever a state held on the device says", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "mum@example.com", role: "family" } }));
    people.current = { ...people.current, isTraveler: false, isFamily: true };
    const { useContent } = await import("./content");
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data?.restaurants.map((r) => r.id)).toEqual(["old-diner"]);
  });
});
