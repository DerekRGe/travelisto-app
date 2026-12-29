// @vitest-environment jsdom
/** Family respond (post-trip F1): reactions toggle at once and roll back if the server says no; replies likewise. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useJournalFeed } from "@/lib/journal";
import type { JournalPost } from "@/shared/api";
import { JournalReactions, JournalReplies } from "./PostResponses";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

let viewer: { name: string; email: string; preview?: boolean } | null = { name: "Mum", email: "mum@example.com" };
vi.mock("@/lib/people", () => ({ usePeople: () => ({ viewer, isFamily: true } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));

const post: JournalPost = {
  id: "post-1",
  author: "Blair",
  trip_date: "2026-11-08",
  kind: null,
  items: [],
  item: null,
  body: "Duck",
  travelers_only: false,
  created_at: "2026-11-08T01:00:00Z",
  mine: false,
  photos: [],
  reactions: [{ key: "heart", by: ["Casey"], mine: false }],
  replies: [],
};
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
let calls: { url: string; method?: string; headers?: Record<string, string> }[];
let failWrites = false;

beforeEach(() => {
  viewer = { name: "Mum", email: "mum@example.com" };
  calls = [];
  failWrites = false;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, headers: init?.headers as Record<string, string> });
      if (init?.method && init.method !== "GET") return failWrites ? json({ error: "nope" }, 503) : json(init.method === "POST" ? { id: "x", author: "Mum", family: true, body: "Lovely", lang: "en", created_at: "2026-11-08T02:00:00Z", mine: true, removable: true } : { ok: true });
      return json({ posts: [post], seen: { feed: null, activity: null } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The cards read the shared feed copy, as on the Journal page. */
function Feed() {
  const feed = useJournalFeed();
  return (
    <>
      {feed.posts?.map((p) => (
        <div key={p.id}>
          <JournalReactions post={p} />
          <JournalReplies post={p} open />
        </div>
      ))}
    </>
  );
}

it("a tap reacts at once, with an idempotency key, and a second tap takes it back", async () => {
  render(<Feed />);
  const love = await screen.findByRole("button", { name: "Love: Casey" });
  expect(love.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(love);
  const on = await screen.findByRole("button", { name: "Love: Casey, Mum" });
  expect(on.getAttribute("aria-pressed")).toBe("true");
  const put = calls.find((c) => c.method === "PUT")!;
  expect(put.url).toBe("/api/journal/post-1/reactions/heart");
  expect(put.headers?.["x-idempotency-key"]).toMatch(/^w-/);
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  fireEvent.click(on);
  await screen.findByRole("button", { name: "Love: Casey" });
  expect(calls.some((c) => c.method === "DELETE")).toBe(true);
});

it("rolls a reaction back when it can't be saved", async () => {
  failWrites = true;
  render(<Feed />);
  fireEvent.click(await screen.findByRole("button", { name: "Wow" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Wow" }).getAttribute("aria-pressed")).toBe("false"));
});

it("a reply shows at once; a failed one comes back into the box", async () => {
  render(<Feed />);
  const box = await screen.findByLabelText("Write a reply");
  fireEvent.change(box, { target: { value: "Lovely" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Lovely")).toBeTruthy();
  failWrites = true;
  fireEvent.change(box, { target: { value: "Again" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect((box as HTMLTextAreaElement).value).toBe("Again"));
  expect(screen.queryAllByText("Again", { selector: "p" })).toHaveLength(0);
});

it("a preview can't respond: only the reactions someone gave show, and there's no reply box", async () => {
  viewer = { name: "Alex", email: "alex@example.com", preview: true };
  render(<Feed />);
  const love = await screen.findByRole("button", { name: "Love: Casey" });
  expect((love as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Wow" })).toBeNull();
  expect(screen.queryByLabelText("Write a reply")).toBeNull();
});
