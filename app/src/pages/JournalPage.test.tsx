// @vitest-environment jsdom
/** Freshness (post-trip F4): Latest / By day, and "new since your last visit" from the person's marker. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JournalPost, JournalSeen } from "@/shared/api";
import JournalPage from "./JournalPage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

let isFamily = true;
let seen: JournalSeen = { feed: "2026-11-09T12:00:00.000Z", activity: null };
const post = (id: string, trip_date: string, created_at: string, mine = false): JournalPost => ({ id, author: "Blair", trip_date, kind: null, items: [], item: null, body: id, travelers_only: false, created_at, mine, photos: [] });
const posts = [
  post("old-day15", "2026-11-08", "2026-11-08T10:00:00.000Z"),
  post("late-day15", "2026-11-08", "2026-11-10T09:00:00.000Z"),
  post("new-day16", "2026-11-09", "2026-11-09T20:00:00.000Z"),
  post("mine-day17", "2026-11-10", "2026-11-10T10:00:00.000Z", true),
];
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => ({ isFamily, viewer: { name: "Mum", email: "mum@example.com", role: "family" }, accountGeneration: 1, connection: "online", refresh: async () => {} } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/journal", () => ({ useJournal: () => ({ posts, seen, waiting: [], failed: false, canCompose: false, delivery: { state: "idle" } }) }));
vi.mock("@/components/family/JournalPostCard", () => ({
  JournalPostCard: ({ post, isNew, showDay }: { post: JournalPost; isNew?: boolean; showDay?: boolean }) => (
    <article data-testid="card" data-new={isNew ? "yes" : "no"} data-day={showDay ? "yes" : "no"}>
      {post.id}
    </article>
  ),
  useMoveToComment: () => () => undefined,
}));
vi.mock("@/components/journal/JournalComposerHost", () => ({ reopenJournalDraft: () => {} }));
vi.mock("@/components/NotifyPrompt", () => ({ NotifyPrompt: () => null }));

let puts: unknown[];
beforeEach(() => {
  isFamily = true;
  seen = { feed: "2026-11-09T12:00:00.000Z", activity: null };
  localStorage.clear();
  puts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") puts.push(JSON.parse(String(init.body)));
      return Promise.resolve(new Response(JSON.stringify(seen), { headers: { "content-type": "application/json" } }));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const cards = (root: HTMLElement = document.body) => within(root).getAllByTestId("card").map((c) => c.textContent);

it("family start on Latest: what's new since their last visit first (never their own), then Earlier, newest added first", async () => {
  render(<MemoryRouter><JournalPage /></MemoryRouter>);
  const fresh = screen.getByRole("region", { name: "2 new since your last visit" });
  expect(cards(fresh)).toEqual(["late-day15", "new-day16"]);
  expect(cards(screen.getByRole("region", { name: "Earlier" }))).toEqual(["mine-day17", "old-day15"]);
  expect(screen.getAllByTestId("card").every((c) => c.dataset.day === "yes")).toBe(true);
  // The marker moves to the newest post, on the server too.
  await waitFor(() => expect(puts[0]).toMatchObject({ feed: "2026-11-10T10:00:00.000Z" }));
});

it("By day files posts under their day, marks the new ones and says how many", () => {
  isFamily = false;
  render(<MemoryRouter><JournalPage /></MemoryRouter>);
  expect(screen.getByRole("radio", { name: "By day" }).getAttribute("aria-checked")).toBe("true");
  expect(cards()).toEqual(["mine-day17", "new-day16", "late-day15", "old-day15"]);
  expect(screen.getByRole("status").textContent).toBe("2 new since your last visit");
  expect(screen.getAllByTestId("card").filter((c) => c.dataset.new === "yes").map((c) => c.textContent)).toEqual(["new-day16", "late-day15"]);
  fireEvent.click(screen.getByRole("radio", { name: "Latest" }));
  expect(screen.getByRole("region", { name: "2 new since your last visit" })).toBeTruthy();
});

it("someone who has never looked sees no divider", () => {
  seen = { feed: null, activity: null };
  render(<MemoryRouter><JournalPage /></MemoryRouter>);
  expect(screen.queryByText(/new since your last visit/)).toBeNull();
  expect(cards()).toEqual(["mine-day17", "late-day15", "new-day16", "old-day15"]);
});

it("this phone's later marker wins over an older one from the server", () => {
  localStorage.setItem("fx27.journal.seen.mum@example.com", JSON.stringify({ feed: "2026-11-10T00:00:00.000Z" }));
  render(<MemoryRouter><JournalPage /></MemoryRouter>);
  expect(cards(screen.getByRole("region", { name: "1 new since your last visit" }))).toEqual(["late-day15"]);
});
