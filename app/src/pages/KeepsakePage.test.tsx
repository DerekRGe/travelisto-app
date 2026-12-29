// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const data: ContentData = {
  generatedAt: "2027-01-25T00:00:00Z",
  trip: { start: "2027-02-09", end: "2027-02-14" },
  transport: [],
  hotels: [],
  images: { john: { file: "john.jpg" }, temple: { file: "temple.jpg" } },
  experiences: [],
  restaurants: [],
  shopping: [],
  places: [],
  destinations: [],
  days: [
    { date: "2027-02-10", city: "sintra", title: "Mount John", stops: [{ time: "09:00", title: "Mount John", ref: "john", kind: "sight" }, { time: "14:00", title: "Lakeside Chapel", ref: "temple", kind: "sight" }] },
    { date: "2027-02-11", city: "sintra", title: "Quiet day", stops: [{ time: "10:00", title: "Lake walk", ref: "courtyard", kind: "sight" }] },
  ],
};
const post = (id: string, over: Record<string, unknown> = {}) => ({ id, author: "Blair", trip_date: "2027-02-10", kind: null, items: [], item: null, body: `body-${id}`, travelers_only: false, created_at: "2027-02-10T09:00:00Z", mine: false, photos: [], ...over });
const posts = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data, status: "ready", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({ viewer: { email: "mum@example.com", role: "family" }, accountGeneration: 0, isFamily: true, stopOutcomes: new Map() } satisfies PeopleData),
  useOptionalPeople: () => ({ isFamily: true } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/journal", () => ({ useJournal: () => ({ posts: posts.value }) }));
vi.mock("@/lib/family-presence", async (orig) => ({
  ...(await orig<typeof import("@/lib/family-presence")>()),
  usePresence: () => ({ checkins: [], outcomes: [{ stop_key: "2027-02-10~john", outcome: "done", at: "2027-02-10T03:00:00Z" }] }),
}));

import KeepsakePage from "./KeepsakePage";
import type { ContentData, ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const at = (date: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T00:00:00Z`));
};
const show = () =>
  render(
    <MemoryRouter initialEntries={["/keepsake"]}>
      <Routes>
        <Route path="/keepsake" element={<KeepsakePage />} />
        <Route path="/" element={<p>home-page</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); } });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
beforeEach(() => {
  posts.value = [post("shared", { photos: ["ph1"], items: [{ id: "john", kind: "experience", name: "Mount John" }] }), post("private", { travelers_only: true, body: "secret-budget-talk", photos: ["ph2"] })];
  at("2027-02-18");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the keepsake route follows the trip's phase", () => {
  it.each(["2026-12-03", "2027-02-03", "2027-02-11"])("is hidden on %s: it goes Home", (day) => {
    vi.useRealTimers();
    at(day);
    show();
    expect(screen.getByText("home-page")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1, name: /Keepsake/ })).toBeNull();
  });
  it("opens once the trip is over", () => {
    show();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Keepsake");
  });
});

describe("the keepsake as a family member", () => {
  it("is the trip as it happened: Went stops with posts and real photos, everything else only as planned", () => {
    show();
    const day = screen.getByRole("article", { name: "Mount John" });
    expect(within(day).getByText(/Mount John/, { selector: "p" })).toBeInTheDocument();
    expect(within(day).getByText("body-shared")).toBeInTheDocument();
    expect(day.querySelector('img[src="/api/journal/photos/ph1"]')).not.toBeNull();
    expect(within(day).getByText("Planned: Lakeside Chapel")).toBeInTheDocument();
    // No stock plan photo stands in for a trip photo.
    expect(document.querySelector('img[src*="john.jpg"], img[src*="temple.jpg"]')).toBeNull();
  });
  it("shows a day with no photos or posts as its planned stops, without saying what it lacks (S-F22)", () => {
    show();
    const quiet = screen.getByRole("article", { name: "Quiet day" });
    expect(within(quiet).getByText("Planned: Lake walk")).toBeInTheDocument();
    expect(quiet.textContent).not.toMatch(/No photos|no posts/i);
  });
  it("shows nothing private: no travelers-only post or photo, no money, votes or bookings", () => {
    show();
    expect(screen.queryByText("secret-budget-talk")).toBeNull();
    expect(document.querySelector('img[src$="/ph2"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/\$|NZ\$|A\$|price|budget|spend|vote|booking|booked|reservation|ticket/i);
  });
  it("opens the photo gallery, with only shared photos", () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: "Photos" }));
    const imgs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(imgs).toEqual(["/api/journal/photos/ph1"]);
    fireEvent.click(screen.getByRole("button", { name: /Open photo/ }));
    expect(screen.getByText("Photo 1 of 1")).toBeInTheDocument();
  });
  it("says its numbers in one line on the cover, with no money", () => {
    show();
    const cover = screen.getByRole("region", { name: "Keepsake" });
    expect(cover).toHaveTextContent(/2 days/);
    expect(cover).toHaveTextContent(/2 days, 1 city, 1 place we went to, 1 photo and 1 post(?!s)/);
  });
  it("hides a count that is zero (O-F33): no photos and no posts say nothing", () => {
    posts.value = [];
    show();
    const cover = screen.getByRole("region", { name: "Keepsake" });
    expect(cover).toHaveTextContent(/2 days/);
    expect(cover.textContent).not.toMatch(/\b0\b|photo|post/);
    expect(document.body.textContent).not.toMatch(/(^|\D)0 (days|cities|places|photos|posts)/);
  });
});
