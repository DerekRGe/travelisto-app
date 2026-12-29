// @vitest-environment jsdom
/**
 * Q.11 (R4): a payload from a queue format this code does not read is held as it is. Before anything else looks at it,
 * the format version decides: it is not renamed (the temp-id rewrite after an add), not shown on screen (no optimistic
 * overlay, no outcome event to its owner), not parsed for its entity with a def that may not fit it, and not deleted.
 * Current-format writes around it keep going. The Worker is a stand-in `fetch`; no timers.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { QUEUE_VERSION } from "./write-queue";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair"] };
const QUEUE = `fx27:write-queue:v1:${encodeURIComponent(alex.email)}`;
const state = (): PeopleState => ({ me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const real = { id: "pc-real01", topic: "t", title: "Buy adapters", due: null, who: "group", created_by: "Alex", created_at: "2026-11-13T00:00:00Z", status: "active" };

let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const rawQueue = () => JSON.parse(localStorage.getItem(QUEUE) ?? "[]") as { id: string; kind: string; v?: number }[];
const bytesOf = (ids: string[]) => ids.map((id) => JSON.stringify(rawQueue().find((w) => w.id === id) ?? null));

function server() {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    calls.push(key);
    if (key === "GET /api/me") return json(alex);
    if (key === "GET /api/state") return json(state());
    if (key === "POST /api/prep/custom") return json(real, 201);
    if (key.startsWith("PUT /api/votes/")) return json({ ok: true });
    if (key === "PUT /api/checklist") return json({ ok: true });
    return json({ error: "not found" }, 404);
  }));
  return { calls, count: (k: string) => calls.filter((c) => c === k).length };
}
const remember = () => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: alex, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(alex.email)}`, JSON.stringify({ state: state(), at: "2026-01-01T00:00:00Z" }));
};
const w = (id: string, kind: string, args: unknown, extra: object = {}) => ({ id, kind, args, user: "Alex", at: "2026-11-13T00:00:00.000Z", ...extra });
const FUTURE = QUEUE_VERSION + 1;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a payload from a newer queue format stays exactly as it was stored (R4)", () => {
  it("is not renamed when the add it names is delivered, not shown, not deleted, and the current-format writes around it go", async () => {
    remember();
    const temp = { ...real, id: "tmp-futur1" };
    const held = [
      // Names the temp id of the add ahead of it: a rename must not touch it.
      w("w-future-rename", "prep.remove", { id: "tmp-futur1", note: "from a newer app" }, { v: FUTURE }),
      // A known kind in a newer format: this code's `apply` must not show it.
      w("w-future-vote01", "vote", { target_id: "h-5", value: 1, more: { shape: "changed" } }, { v: FUTURE }),
      // A known kind whose newer args do not even have the shape this code's `entity` reads.
      w("w-future-plan01", "plan.write", { steps: ["x"] }, { v: FUTURE }),
      // A kind this code never defined.
      w("w-future-kind01", "future.thing", { id: "tmp-futur1" }, { v: 1 }),
    ];
    localStorage.setItem(QUEUE, JSON.stringify([w("w-add-0000001", "prep.add", { input: { topic: "t", title: "Buy adapters", who: "group" }, temp }, { v: 1 }), ...held]));
    const before = bytesOf(held.map((h) => h.id));
    const srv = server();
    mount();
    // The add is delivered: the point at which every later write naming its temp id used to be rewritten.
    await waitFor(() => expect(srv.count("POST /api/prep/custom")).toBe(1));
    await waitFor(() => expect(rawQueue().map((x) => x.id)).not.toContain("w-add-0000001"));
    expect(bytesOf(held.map((h) => h.id))).toEqual(before);
    // The interface says an update is needed, for all of them, and shows none of them.
    await waitFor(() => expect(api.needsUpdateWrites.map((x) => x.id)).toEqual(held.map((h) => h.id)));
    expect(api.myVote("h-5")).toBe(0);
    // A current-format write made now goes, and the held ones are still untouched, also after a reload.
    await act(async () => void (await api.vote("h-2", 1)));
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(srv.calls.filter((c) => c.includes("h-5"))).toEqual([]);
    expect(bytesOf(held.map((h) => h.id))).toEqual(before);
    cleanup();
    mount();
    await waitFor(() => expect(api.needsUpdateWrites).toHaveLength(held.length));
    expect(bytesOf(held.map((h) => h.id))).toEqual(before);
    expect(api.myVote("h-5")).toBe(0);
    expect(rawQueue().map((x) => x.id)).toEqual(held.map((h) => h.id));
  });

  it("a held write parked by a newer app is still shown as needing an update, and Retry and Discard of parked writes leave it alone", async () => {
    remember();
    const held = w("w-future-parked", "vote", { target_id: "h-5", value: 1 }, { v: FUTURE, parked: { at: "2026-11-13T00:00:00.000Z", reason: "failed" }, tries: 3 });
    localStorage.setItem(QUEUE, JSON.stringify([held]));
    const before = bytesOf([held.id]);
    server();
    mount();
    await waitFor(() => expect(api.needsUpdateWrites.map((x) => x.id)).toEqual([held.id]));
    expect(api.parkedWrites).toEqual([]);
    await act(async () => {
      await api.retryParkedWrites();
      await api.discardParkedWrites();
    });
    expect(bytesOf([held.id])).toEqual(before);
    expect(api.myVote("h-5")).toBe(0);
  });

  it("after the app is updated (a reader for that format), the write is sent", async () => {
    remember();
    // Not a real update: the same entry with the version this code reads, as the updated app would find it.
    localStorage.setItem(QUEUE, JSON.stringify([w("w-now-readable1", "vote", { target_id: "h-5", value: 1 }, { v: QUEUE_VERSION })]));
    const srv = server();
    mount();
    await waitFor(() => expect(srv.count("PUT /api/votes/h-5")).toBe(1));
  });
});
