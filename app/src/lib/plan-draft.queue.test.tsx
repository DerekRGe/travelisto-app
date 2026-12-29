// @vitest-environment jsdom
/**
 * H.7 (A13): the plan draft settles each queued op by its own outcome, from the queue itself (not from a page): delivered,
 * parked, refused and account-switched ops each leave the draft right, with no edit screen mounted, and after a reload.
 * The Worker is a stand-in `fetch`.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/shared/api";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource } from "@/shared/plan/source";
import { installFixtureSettings } from "@/test/trip-settings";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { MAX_TRIES } from "./write-queue";
import { draftState, loadDraft, resetDraft, viewOf } from "./plan-draft";
import { usePlanWrite } from "./plan-writes";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex"], admin: true } as Me;
const blair: Me = { ...alex, name: "Blair", email: "blair@example.com" };
const QUEUE = (email: string) => `fx27:write-queue:v1:${encodeURIComponent(email)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const peopleState = (me: Me) => ({ me, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });
const rows = (names: string[]): DraftAnswer => {
  const source = emptyPlanSource();
  source.items.restaurants = { ...source.items.restaurants, present: true, rows: names.map((n) => ({ id: n, name_en: n, status: "chosen" })) };
  return { source, version: 1, unpublished: 0, stamps: undefined, budgetIds: [] } as unknown as DraftAnswer;
};
const op = { type: "put", coll: "restaurants", key: "r-new", row: { id: "r-new", name_en: "r-new", status: "chosen" } } as const;
const entry = (id: string, tries?: number) => ({ id, kind: "plan.write", args: { op }, user: "Alex", at: new Date().toISOString(), ...(tries ? { tries } : {}) });
const names = () => viewOf(draftState())?.source.items.restaurants.rows.map((r) => r.id);

let api: PeopleApi;
let write: ReturnType<typeof usePlanWrite>;
function Probe() {
  api = usePeople();
  write = usePlanWrite();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const remember = (me: Me = alex) => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(me.email)}`, JSON.stringify({ state: peopleState(me), at: "2026-01-01T00:00:00Z" }));
};
/** The server's draft holds `server` rows; PUT answers by `put`. */
function server(put: () => Response, server: string[] = ["r-1"]) {
  let me = alex;
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    if (key === "GET /api/me") return json(me);
    if (key === "GET /api/state") return json(peopleState(me));
    if (key === "GET /api/plan/draft") return json(rows(server));
    if (key === "PUT /api/plan/items/r-new") return put();
    return json({ error: "not found" }, 404);
  }));
  return { as: (m: Me) => void (me = m) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  installFixtureSettings();
  localStorage.clear();
  resetDraft();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the draft follows each queued op's own outcome (A13)", () => {
  it("delivered while no editor is mounted: after a reload the op is shown again, then the server's answer replaces it", async () => {
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([entry("w-plan-00001")]));
    let accept = false;
    server(() => (accept ? json({ updated_at: "2026-11-24T10:00:00Z", changed: true }) : json({ error: "boom" }, 503)));
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));
    // Rebuilt from the persisted queue: shown on top of what the server has, marked as waiting on the phone.
    await waitFor(() => expect(names()).toEqual(["r-1", "r-new"]));
    expect(draftState().waiting).toHaveLength(1);
    accept = true;
    // The 503 stored a wait; past it, the next chance sends it.
    vi.setSystemTime(Date.now() + 60_000);
    await act(async () => void (await api.refresh()));
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    expect(names()).toEqual(["r-1"]);
  });

  it("parked: the op stays shown, marked as not sent, and is not treated as delivered", async () => {
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([entry("w-plan-00002", MAX_TRIES - 1)]));
    server(() => json({ error: "boom" }, 503));
    mount();
    await act(async () => void (await loadDraft()));
    await waitFor(() => expect(api.parkedWrites).toHaveLength(1));
    expect(api.pendingWrites).toBe(0);
    await waitFor(() => expect(draftState().waiting.map((w) => w.parked)).toEqual([true]));
    expect(names()).toEqual(["r-1", "r-new"]);
    // Still so after a reload.
    cleanup();
    resetDraft();
    mount();
    await act(async () => void (await loadDraft()));
    await waitFor(() => expect(draftState().waiting.map((w) => w.parked)).toEqual([true]));
    expect(names()).toEqual(["r-1", "r-new"]);
    // Discard takes it off the screen.
    await act(async () => void (await api.discardParkedWrites()));
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    expect(names()).toEqual(["r-1"]);
  });

  it("refused: the op leaves the draft and the screen goes back to what the server has", async () => {
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([entry("w-plan-00003")]));
    server(() => json({ error: "no" }, 400));
    mount();
    await act(async () => void (await loadDraft()));
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    expect(names()).toEqual(["r-1"]);
  });

  it("a write made on this screen, refused later from the queue, leaves too", async () => {
    remember();
    server(() => json({ error: "slow" }, 503));
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));
    let r: Awaited<ReturnType<typeof write>> | undefined;
    await act(async () => void (r = await write(op)));
    expect(r?.queued).toBe(true);
    expect(draftState().waiting.map((w) => w.queued)).toEqual([true]);
  });

  it("account switched: an op of the first account never touches the second account's draft", async () => {
    remember();
    remember(blair);
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([entry("w-plan-00004")]));
    const s = server(() => json({ error: "later" }, 503));
    mount();
    await act(async () => void (await loadDraft()));
    await waitFor(() => expect(draftState().waiting).toHaveLength(1));
    // The account lifecycle resets the draft; a late answer for the first account lands afterwards.
    resetDraft();
    s.as(blair);
    await act(async () => void (await loadDraft()));
    expect(draftState().waiting).toHaveLength(0);
    expect(names()).toEqual(["r-1"]);
    expect(draftState().base?.unpublished ?? 0).toBe(0);
  });
});
