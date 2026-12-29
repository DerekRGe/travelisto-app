// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeCacheStorage, installFakeCaches } from "@/test/fake-caches";
import type { ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/items", () => ({
  useItemIndex: () => new Map([["h1", { id: "h1", status: "chosen", lat: 39.9, lng: 116.4 }]]),
} satisfies ItemsMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: undefined } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ isTraveler: true, attachments: [{ id: "a1" }] } satisfies PeopleData),
  fileUrl: (id: string) => `/api/attachments/${id}`,
} satisfies PeopleMock));

const { OfflineCard } = await import("./OfflineCard");

let caches: FakeCacheStorage;

beforeEach(() => {
  caches = installFakeCaches();
  localStorage.clear();
  Object.defineProperty(navigator, "serviceWorker", { value: { controller: {} }, configurable: true });
});

describe("OfflineCard", () => {
  it("M6: 'Remove tickets' keeps the private plan (budget, bookings) on the phone", async () => {
    await (await caches.open("private-tickets-v2")).put("/api/attachments/a1", new Response("ticket"));
    await (await caches.open("private-plan")).put("/api/plan/private", new Response("{}"));
    render(<OfflineCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove tickets from this phone" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(caches.urls("private-tickets-v2")).toHaveLength(0));
    expect(caches.urls("private-plan")).toHaveLength(1);
  });
});

describe("OfflineCard: the last save's result survives a reload", () => {
  const record = (over: object) =>
    localStorage.setItem(
      "fx27:offline-saved:v2",
      JSON.stringify({ at: new Date().toISOString(), status: "complete", files: 700, total: 700, failed: 0, groups: {}, missing: [], ...over }),
    );

  it("a partial save says what's missing and offers 'Retry missing' (not a green tick)", async () => {
    record({ status: "partial", files: 650, failed: 50, groups: { tiles: { total: 600, missing: 48 }, tickets: { total: 2, missing: 2 } } });
    render(<OfflineCard />);
    expect(await screen.findByText(/50 of 700 files are missing/)).toBeInTheDocument();
    expect(screen.getByText("Missing: tickets, parts of the map.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry missing" })).toBeInTheDocument();
  });

  it("a save cut off by closing the page shows as unfinished", async () => {
    record({});
    localStorage.setItem("fx27:offline-running:v1", JSON.stringify({ at: new Date().toISOString() }));
    render(<OfflineCard />);
    expect(await screen.findByText(/didn't finish/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry missing" })).toBeInTheDocument();
  });

  it("a complete save shows the tick and no retry", async () => {
    record({});
    render(<OfflineCard />);
    expect(await screen.findByText(/^Saved/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry missing" })).toBeNull();
  });
});
