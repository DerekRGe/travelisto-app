// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, NewExpense, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople } from "./people";
import { tripSettings } from "@/shared/trip-settings";

const traveler: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const emptyState = (me: Me = traveler): PeopleState => ({
  me,
  backlog: [],
  votes: [],
  comments: [],
  approvals: [],
  bookings: [],
  quotes: [],
  checklist: [],
  expenses: [],
  emails: [],
  attachments: [],
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const scoped = (prefix: string, email: string) => `${prefix}:${encodeURIComponent(email.toLowerCase())}`;

function Status() {
  const people = usePeople();
  return (
    <div>
      <span data-testid="connection">{people.connection}</span>
      <span data-testid="state">{people.state?.me.email ?? "none"}</span>
      <span data-testid="me">{people.me?.email ?? "none"}</span>
      <span data-testid="role">{people.isTraveler ? "traveler" : "family"}</span>
    </div>
  );
}

function ExpenseProbe() {
  const people = usePeople();
  const expense: NewExpense = {
    kind: "expense",
    paid_by: "Alex",
    amount: 10,
    currency: tripSettings().money.localCurrency,
    description: "Tea",
    category: "food",
    date: "2026-11-08",
    split: ["Alex"],
  };
  return (
    <div>
      <span data-testid="connection">{people.connection}</span>
      <span data-testid="expenses">{people.expenses.length}</span>
      <button
        type="button"
        onClick={() => {
          void people.saveExpense(expense).then(() => document.body.setAttribute("data-save", "saved"), () => document.body.setAttribute("data-save", "failed"));
        }}
      >
        Save
      </button>
    </div>
  );
}

function VoteProbe() {
  const people = usePeople();
  return (
    <div>
      <span data-testid="connection">{people.connection}</span>
      <span data-testid="vote">{people.myVote("place-1")}</span>
      <button type="button" onClick={() => void people.vote("place-1", 1).catch(() => {})}>One</button>
      <button type="button" onClick={() => void people.vote("place-1", 2).catch(() => {})}>Two</button>
    </div>
  );
}

describe("PeopleProvider private offline state", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.removeAttribute("data-save");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not expose a previous traveler's cache to a family account", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: traveler, at: "2026-01-01T00:00:00Z" }));
    localStorage.setItem(scoped("fx27:people-state:v2", traveler.email), JSON.stringify({ state: emptyState(), at: "2026-01-01T00:00:00Z" }));
    const family: Me = { name: "Mum", email: "mum@example.com", role: "family", travelers: traveler.travelers };
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe("/api/me");
      return json(family);
    }));

    render(<PeopleProvider><Status /></PeopleProvider>);
    await waitFor(() => expect(screen.getByTestId("connection")).toHaveTextContent("online"));
    expect(screen.getByTestId("state")).toHaveTextContent("none");
    expect(screen.getByTestId("me")).toHaveTextContent("none");
    expect(screen.getByTestId("role")).toHaveTextContent("family");
  });

  it("treats an Access login redirect as an expired sign-in and keeps the cached plan", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: traveler, at: "2026-01-01T00:00:00Z" }));
    localStorage.setItem(scoped("fx27:people-state:v2", traveler.email), JSON.stringify({ state: emptyState(), at: "2026-01-01T00:00:00Z" }));
    const fetchMock = vi.fn(async () => ({ type: "opaqueredirect", ok: false, status: 0, headers: new Headers() }) as unknown as Response);
    vi.stubGlobal("fetch", fetchMock);

    render(<PeopleProvider><Status /></PeopleProvider>);
    await waitFor(() => expect(screen.getByTestId("connection")).toHaveTextContent("signed-out"));
    expect(fetchMock).toHaveBeenCalledWith("/api/me", expect.objectContaining({ redirect: "manual" }));
    expect(screen.getByTestId("state")).not.toHaveTextContent("none");
    expect(localStorage.getItem(scoped("fx27:people-state:v2", traveler.email))).not.toBeNull();
  });

  it("rejects an offline expense when durable storage rejects the outbox write", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: traveler, at: "2026-01-01T00:00:00Z" }));
    localStorage.setItem(scoped("fx27:people-state:v2", traveler.email), JSON.stringify({ state: emptyState(), at: "2026-01-01T00:00:00Z" }));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    const originalSet = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith("fx27:expense-outbox:v2:")) throw new DOMException("Quota exceeded", "QuotaExceededError");
      return originalSet.call(this, key, value);
    });

    render(<PeopleProvider><ExpenseProbe /></PeopleProvider>);
    await waitFor(() => expect(screen.getByTestId("connection")).toHaveTextContent("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(document.body).toHaveAttribute("data-save", "failed"));
    expect(screen.getByTestId("expenses")).toHaveTextContent("0");
    expect(localStorage.getItem(scoped("fx27:expense-outbox:v2", traveler.email))).toBeNull();
  });

  it("serializes optimistic mutations so responses cannot roll each other back", async () => {
    const pendingVotes: Array<(response: Response) => void> = [];
    let voteCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
      const path = String(url);
      if (path === "/api/me") return json(traveler);
      if (path === "/api/state") return json(emptyState());
      if (path === "/api/votes/place-1") {
        voteCalls++;
        return await new Promise<Response>((resolve) => pendingVotes.push(resolve));
      }
      return json({ error: "not found" }, 404);
    }));

    render(<PeopleProvider><VoteProbe /></PeopleProvider>);
    await waitFor(() => expect(screen.getByTestId("connection")).toHaveTextContent("online"));
    fireEvent.click(screen.getByRole("button", { name: "One" }));
    fireEvent.click(screen.getByRole("button", { name: "Two" }));
    await waitFor(() => expect(voteCalls).toBe(1));

    pendingVotes.shift()?.(json({ ok: true }));
    await waitFor(() => expect(voteCalls).toBe(2));
    pendingVotes.shift()?.(json({ ok: true }));
    await waitFor(() => expect(screen.getByTestId("vote")).toHaveTextContent("2"));
  });
});
