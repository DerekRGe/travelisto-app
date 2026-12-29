// @vitest-environment jsdom
/**
 * S1: signing out while an offline spend's save is still on the outbox chain. The delete has to go after
 * that write, or the write puts the op back and it resends at the next sign-in.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, NewExpense, PeopleState } from "@/shared/api";

const store = vi.hoisted(() => ({
  ops: [] as unknown[],
  deletes: 0,
  gate: null as Promise<void> | null,
  updates: 0,
}));

vi.mock("./outbox-store", async (original) => ({
  ...(await original<typeof import("./outbox-store")>()),
  loadOutbox: async () => store.ops,
  loadOutboxStrict: async () => store.ops,
  loadOutboxState: async () => ({ ops: store.ops, degraded: false }),
  saveOutbox: async (_: string, ops: unknown[]) => void (store.ops = ops),
  updateOutbox: async (_: string, f: (ops: unknown[]) => unknown[]) => {
    store.updates++;
    const next = f(store.ops);
    await store.gate; // A slow write: read before the sign-out, committed after it.
    store.ops = next;
    return next;
  },
  deleteOutbox: async () => {
    store.deletes++;
    store.ops = [];
  },
}));

import { PeopleProvider, usePeople, type PeopleApi } from "./people";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const state: PeopleState = { me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] };
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
const spend: NewExpense = { kind: "expense", paid_by: "Alex", amount: 10, currency: "NZD", description: "Tea", category: "food", date: "2026-11-08", split: ["Alex"] };

let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}

beforeEach(() => {
  store.ops = [];
  store.deletes = 0;
  store.updates = 0;
  store.gate = null;
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
    if (String(url) === "/api/me") return json(alex);
    if (String(url) === "/api/state") return json(state);
    throw new TypeError("offline");
  }));
  vi.stubGlobal("location", { ...window.location, assign: vi.fn() });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("sign-out and the outbox", () => {
  it("deletes the outbox after a save already on the chain, so the op can't come back", async () => {
    render(<PeopleProvider><Probe /></PeopleProvider>);
    await waitFor(() => expect(api.connection).toBe("online"));

    let release!: () => void;
    store.gate = new Promise<void>((r) => { release = r; });
    let saved!: Promise<unknown>;
    act(() => { saved = api.saveExpense(spend, "ex-signout1").catch(() => {}); });
    await waitFor(() => expect(store.updates).toBe(1));

    let finished = false;
    let signedOut!: Promise<void>;
    act(() => { signedOut = api.signOut().then(() => { finished = true; }); });
    await act(async () => { await Promise.resolve(); });
    expect(store.deletes).toBe(0);
    expect(finished).toBe(false);

    release();
    await act(async () => { await saved; await signedOut; });
    // The spend outbox and the write queue.
    expect(store.deletes).toBe(2);
    expect(store.ops).toEqual([]);
    expect(window.location.assign).toHaveBeenCalledWith("/api/sign-in");
  });

  it("ends the session on the server, then goes to the sign-in page", async () => {
    render(<PeopleProvider><Probe /></PeopleProvider>);
    await waitFor(() => expect(api.connection).toBe("online"));
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    await act(async () => { await api.signOut(); });
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/sign-out", expect.objectContaining({ method: "POST", credentials: "same-origin" }));
    expect(window.location.assign).toHaveBeenCalledWith("/api/sign-in");
  });

  it("still goes to the sign-in page when the server can't be reached", async () => {
    render(<PeopleProvider><Probe /></PeopleProvider>);
    await waitFor(() => expect(api.connection).toBe("online"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await act(async () => { await api.signOut(); });
    expect(window.location.assign).toHaveBeenCalledWith("/api/sign-in");
  });

  it("a stuck save can't hold the sign-out past its time limit", async () => {
    render(<PeopleProvider><Probe /></PeopleProvider>);
    await waitFor(() => expect(api.connection).toBe("online"));
    store.gate = new Promise<void>(() => {});
    act(() => { void api.saveExpense(spend, "ex-signout2").catch(() => {}); });
    await waitFor(() => expect(store.updates).toBe(1));

    vi.useFakeTimers();
    let done = false;
    void api.signOut().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(2600);
    expect(done).toBe(true);
  });
});
