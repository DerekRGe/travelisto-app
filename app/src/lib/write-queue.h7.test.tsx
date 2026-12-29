// @vitest-environment jsdom
/**
 * H.7 (A9, A14): the write queue respects a stored back-off at every flush entry, and keeps what it does not know.
 * The clock is faked (Date only, so the page's own waits still run); the Worker is a stand-in `fetch`.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const QUEUE = (email: string) => `fx27:write-queue:v1:${encodeURIComponent(email)}`;
const state = (): PeopleState => ({ me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
type Handler = (n: number) => Response | Promise<Response>;
function server(routes: Record<string, Handler>) {
  const counts = new Map<string, number>();
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const h = routes[key];
    return h ? h(n) : json({ error: "not found" }, 404);
  }));
  return { count: (key: string) => counts.get(key) ?? 0 };
}
let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const stored = () => JSON.parse(localStorage.getItem(QUEUE(alex.email)) ?? "[]") as { id: string; kind: string; notBefore?: number; v?: number }[];
const remember = () => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: alex, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(alex.email)}`, JSON.stringify({ state: state(), at: "2026-01-01T00:00:00Z" }));
};
const base: Record<string, Handler> = { "GET /api/me": () => json(alex), "GET /api/state": () => json(state()) };
const T0 = new Date("2026-11-24T10:00:00.000Z");

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a stored back-off holds at every flush entry (A9)", () => {
  it("a five-minute Retry-After holds against a new write, a refresh and an in-flight flush asking again", async () => {
    remember();
    let release: (r: Response) => void = () => {};
    const srv = server({
      ...base,
      "PUT /api/votes/h-1": (n) => (n === 1 ? new Promise<Response>((r) => (release = r)) : json({ ok: true })),
      "PUT /api/votes/h-2": () => json({ ok: true }),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let first: Promise<unknown> = Promise.resolve();
    await act(async () => {
      first = api.vote("h-1", 2);
    });
    await waitFor(() => expect(srv.count("PUT /api/votes/h-1")).toBe(1));
    // While that one is in flight: a new write and a refresh both ask for a flush.
    await act(async () => {
      void api.vote("h-2", 1);
      await api.refresh();
    });
    await act(async () => {
      release(json({ error: "slow down" }, 429, { "retry-after": "300" }));
      await first;
    });
    await waitFor(() => expect(stored().find((w) => w.kind === "vote")?.notBefore).toBeGreaterThan(Date.now() + 299_000));
    // Nothing goes during the five minutes: not the retry, not the write behind it.
    await act(async () => {
      await api.refresh();
      void api.vote("h-3", 1);
      await api.refresh();
    });
    vi.setSystemTime(new Date(T0.getTime() + 4 * 60_000));
    await act(async () => {
      await api.refresh();
    });
    expect(srv.count("PUT /api/votes/h-1")).toBe(1);
    expect(srv.count("PUT /api/votes/h-2")).toBe(0);
    // Past it, the next chance sends the oldest first.
    vi.setSystemTime(new Date(T0.getTime() + 5 * 60_000 + 1_000));
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(srv.count("PUT /api/votes/h-1")).toBe(2));
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
  });

  it("a stored back-off further off than the longest wait (set while the clock was ahead) holds no longer than that wait from now", async () => {
    remember();
    // Stored while the phone's clock was a day ahead; the clock has since been put right.
    const w = { id: "w-skewed-0001", kind: "vote", args: { target_id: "h-1", value: 1 }, user: "Alex", at: "2026-11-24T09:00:00.000Z", v: 1, tries: 1, notBefore: T0.getTime() + 24 * 60 * 60_000 };
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([w, { ...w, id: "w-behind-0001", args: { target_id: "h-2", value: 1 }, tries: 0, notBefore: undefined }]));
    const srv = server({ ...base, "PUT /api/votes/h-1": () => json({ ok: true }), "PUT /api/votes/h-2": () => json({ ok: true }) });
    mount();
    // Not believed: the write goes at the first chance, and the one behind it follows.
    await waitFor(() => expect(srv.count("PUT /api/votes/h-1")).toBe(1));
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
    await waitFor(() => expect(stored()).toEqual([]));
  });
});

describe("what this version does not know stays in the queue (A14)", () => {
  const w = (id: string, kind: string, args: unknown, extra: object = {}) => ({ id, kind, args, user: "Alex", at: "2026-11-13T00:00:00.000Z", ...extra });
  it("an unknown kind and a newer payload version are kept; the known write behind them goes, unless it is about the same thing", async () => {
    remember();
    localStorage.setItem(
      QUEUE(alex.email),
      JSON.stringify([
        w("w-unknown-001", "future.thing", { target_id: "h-9" }, { v: 1 }),
        w("w-newer-0001", "vote", { target_id: "h-5", value: 1 }, { v: 99 }),
        w("w-known-0001", "vote", { target_id: "h-2", value: 1 }),
        w("w-same-00001", "vote", { target_id: "h-9", value: 1 }),
      ]),
    );
    const srv = server({ ...base, "PUT /api/votes/h-2": () => json({ ok: true }), "PUT /api/votes/h-9": () => json({ ok: true }), "PUT /api/votes/h-5": () => json({ ok: true }) });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
    await waitFor(() => expect(stored().map((x) => x.id)).toEqual(["w-unknown-001", "w-newer-0001", "w-same-00001"]));
    expect(srv.count("PUT /api/votes/h-9")).toBe(0);
    expect(srv.count("PUT /api/votes/h-5")).toBe(0);
    await waitFor(() => expect(api.needsUpdateWrites.map((x) => x.id)).toEqual(["w-unknown-001", "w-newer-0001"]));
    // Still there after a reload, still not sent.
    cleanup();
    mount();
    await waitFor(() => expect(api.needsUpdateWrites).toHaveLength(2));
    expect(stored()).toHaveLength(3);
  });

  it("a person can discard what needs an update: it leaves storage, and the write it held goes", async () => {
    remember();
    localStorage.setItem(
      QUEUE(alex.email),
      JSON.stringify([
        w("w-unknown-001", "future.thing", { target_id: "h-9" }, { v: 1 }),
        w("w-newer-0001", "vote", { target_id: "h-5", value: 1 }, { v: 99 }),
        w("w-same-00001", "vote", { target_id: "h-9", value: 1 }),
      ]),
    );
    const srv = server({ ...base, "PUT /api/votes/h-9": () => json({ ok: true }), "PUT /api/votes/h-5": () => json({ ok: true }) });
    mount();
    await waitFor(() => expect(api.needsUpdateWrites).toHaveLength(2));
    // The newer-format write of a known kind is not shown on the phone meanwhile (Q.11: this code does not interpret it).
    expect(api.myVote("h-5")).toBe(0);
    expect(srv.count("PUT /api/votes/h-9")).toBe(0);
    await act(async () => {
      await api.discardNeedsUpdateWrites();
    });
    expect(api.needsUpdateWrites).toEqual([]);
    expect(api.myVote("h-5")).toBe(0);
    // Neither discarded write is ever sent; the write that waited behind the unknown one goes now.
    await waitFor(() => expect(srv.count("PUT /api/votes/h-9")).toBe(1));
    await waitFor(() => expect(stored()).toEqual([]));
    expect(srv.count("PUT /api/votes/h-5")).toBe(0);
  });

  it("an older stored payload (no version) is still read and sent, and new writes carry the version", async () => {
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([w("w-old-000001", "vote", { target_id: "h-2", value: 1 })]));
    const srv = server({ ...base, "PUT /api/votes/h-2": () => json({ ok: true }), "PUT /api/votes/h-1": () => json({ error: "x" }, 503) });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
    await act(async () => {
      void api.vote("h-1", 2);
    });
    await waitFor(() => expect(stored()[0]?.v).toBe(1));
  });
});
