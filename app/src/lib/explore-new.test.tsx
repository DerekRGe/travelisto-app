// @vitest-environment jsdom
/**
 * What is new in Explore for me, in the app (lib/explore-new.ts): an option is seen one at a time, never by opening its list; a mark
 * that could not be sent is taken back and sent again; and the answer is asked for again on entering a page that shows it.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExploreNew } from "@/shared/explore-new";

const s = vi.hoisted(() => ({
  account: "u-0",
  answer: { found: [], seen: [] } as { found: { id: string; kind: string; at: string }[]; seen: string[] },
  /** What a PUT does: resolve, or reject as a phone with no signal does. */
  put: "ok" as "ok" | "fail",
  request: null as unknown as import("vitest").Mock<(method: string, url: string, opts?: { json?: { ids: string[] } }) => Promise<unknown>>,
}));
vi.mock("@/lib/people-api", () => ({ request: (method: string, url: string, opts?: { json?: { ids: string[] } }) => s.request(method, url, opts) }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => ({ isTraveler: true, myId: s.account, myVote: () => 0 } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/content", () => ({
  useContent: () => ({ data: { restaurants: [{ id: "corner-noodles", status: "suggested", name_en: "Corner Noodles" }, { id: "quay-bakery", status: "suggested", name_en: "Quay Bakery" }], experiences: [], shopping: [], hotels: [] } } satisfies ContentResult),
} satisfies ContentMock));

import { EXPLORE_NEW_ENTRY_MS, EXPLORE_SEEN_SEND_MS, markExploreSeen, useExploreVisit, useNewInExplore } from "./explore-new";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const calls = (method: string) => s.request.mock.calls.filter((c) => c[0] === method);
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
let n = 0;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  // The store is one per page load: a new account each test starts it clean.
  s.account = `u-${++n}`;
  s.put = "ok";
  s.answer = {
    found: [
      { id: "corner-noodles", kind: "restaurant", at: "2026-12-02T09:00:00.000Z" },
      { id: "quay-bakery", kind: "restaurant", at: "2026-12-01T09:00:00.000Z" },
    ],
    seen: [],
  };
  s.request = vi.fn(async (method: string, _url: string, opts?: { json?: { ids: string[] } }) => {
    if (method === "GET") return structuredClone(s.answer) as ExploreNew;
    if (s.put === "fail") throw new Error("offline");
    s.answer.seen = [...new Set([...s.answer.seen, ...(opts?.json?.ids ?? [])])];
    return structuredClone(s.answer) as ExploreNew;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const names = (r: { current: ReturnType<typeof useNewInExplore> }) => r.current.restaurant.map((o) => o.name);

describe("what is new in Explore, in the app", () => {
  it("opening a list records nothing: an option is seen when its own mark was on screen, and only that one", async () => {
    const visit = renderHook(() => useExploreVisit("restaurant"));
    const home = renderHook(() => useNewInExplore());
    await settle();
    expect([...visit.result.current].sort()).toEqual(["corner-noodles", "quay-bakery"]);
    await settle(EXPLORE_SEEN_SEND_MS * 3);
    expect(calls("PUT")).toHaveLength(0);
    expect(names(home.result)).toEqual(["Corner Noodles", "Quay Bakery"]);

    // One card was on screen; the other is behind a filter.
    act(() => markExploreSeen(["corner-noodles"]));
    expect(names(home.result)).toEqual(["Quay Bakery"]); // at once
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT").map((c) => c[2]?.json)).toEqual([{ ids: ["corner-noodles"] }]);
    expect(names(home.result)).toEqual(["Quay Bakery"]);
    // Its mark in the list stays for this visit.
    expect([...visit.result.current].sort()).toEqual(["corner-noodles", "quay-bakery"]);
  });

  it("cards that come on screen together are one request, and one already sent is not sent again", async () => {
    const home = renderHook(() => useNewInExplore());
    await settle();
    act(() => markExploreSeen(["corner-noodles"]));
    act(() => markExploreSeen(["quay-bakery"]));
    act(() => markExploreSeen(["corner-noodles"]));
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT").map((c) => c[2]?.json)).toEqual([{ ids: ["corner-noodles", "quay-bakery"] }]);
    act(() => markExploreSeen(["quay-bakery"]));
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT")).toHaveLength(1);
    expect(names(home.result)).toEqual([]);
  });

  it("a mark that could not be sent is taken back, so the option is new again, and is sent again when there is signal", async () => {
    const home = renderHook(() => useNewInExplore());
    await settle();
    s.put = "fail";
    act(() => markExploreSeen(["corner-noodles"]));
    expect(names(home.result)).toEqual(["Quay Bakery"]);
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT")).toHaveLength(1);
    // Not sent: it is not left looking seen on this device only.
    expect(names(home.result)).toEqual(["Corner Noodles", "Quay Bakery"]);

    // Signal is back: the same mark goes again, with nothing more from me.
    s.put = "ok";
    act(() => void window.dispatchEvent(new Event("online")));
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT").map((c) => c[2]?.json)).toEqual([{ ids: ["corner-noodles"] }, { ids: ["corner-noodles"] }]);
    expect(names(home.result)).toEqual(["Quay Bakery"]);
    expect(s.answer.seen).toEqual(["corner-noodles"]);
  });

  it("seeing the option again after a failed mark sends it again", async () => {
    const home = renderHook(() => useNewInExplore());
    await settle();
    s.put = "fail";
    act(() => markExploreSeen(["corner-noodles"]));
    await settle(EXPLORE_SEEN_SEND_MS);
    s.put = "ok";
    act(() => markExploreSeen(["corner-noodles"]));
    await settle(EXPLORE_SEEN_SEND_MS);
    expect(calls("PUT")).toHaveLength(2);
    expect(names(home.result)).toEqual(["Quay Bakery"]);
  });

  it("asks again on entering Home or a list, so a run's finds appear in a tab that stayed open; two parts of one page ask once", async () => {
    const first = renderHook(() => useNewInExplore());
    renderHook(() => useExploreVisit("restaurant")); // the same page: one request
    await settle();
    expect(calls("GET")).toHaveLength(1);
    first.unmount();

    // Later, with the tab never hidden, a run finds another place and the person goes back to Home.
    await settle(EXPLORE_NEW_ENTRY_MS);
    s.answer.found = [{ id: "quay-bakery", kind: "restaurant", at: "2026-12-03T11:00:00.000Z" }];
    const again = renderHook(() => useNewInExplore());
    await settle();
    expect(calls("GET")).toHaveLength(2);
    expect(names(again.result)).toEqual(["Quay Bakery"]);
  });

  it("a find older than the days it stays new is not new, whatever this device still holds", async () => {
    s.answer.found = [
      { id: "corner-noodles", kind: "restaurant", at: "2026-11-13T09:00:00.000Z" },
      { id: "quay-bakery", kind: "restaurant", at: "2026-12-02T09:00:00.000Z" },
    ];
    const home = renderHook(() => useNewInExplore());
    await settle();
    expect(names(home.result)).toEqual(["Quay Bakery"]);
  });
});
