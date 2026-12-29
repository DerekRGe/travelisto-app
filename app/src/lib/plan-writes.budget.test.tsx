// @vitest-environment jsdom
/**
 * Q.11 (R3): a budget row added offline shows under a temporary id, and the screens let a person edit or delete it before the
 * server has numbered it (plan-lists.ts keys the list by `budgetIds`, the row editor takes that key). Those later writes must go
 * out under the id the server gave the row, also after a reload; the draft's own waiting ops follow the same rename.
 * The Worker is a stand-in `fetch`; no timers.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/shared/api";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource, type Row } from "@/shared/plan/source";
import { installFixtureSettings } from "@/test/trip-settings";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { draftState, loadDraft, resetDraft, viewOf, type PlanOp } from "./plan-draft";
import { usePlanWrite } from "./plan-writes";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex"], admin: true } as Me;
const QUEUE = `fx27:write-queue:v1:${encodeURIComponent(alex.email)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const peopleState = { me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] };
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

let api: PeopleApi;
let write: ReturnType<typeof usePlanWrite>;
function Probe() {
  api = usePeople();
  write = usePlanWrite();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);

/** The Worker's budget table: POST numbers a row, PUT and DELETE take that number. Everything is recorded. */
function worker() {
  const s = {
    offline: false,
    rows: [] as { id: number; row: Row }[],
    calls: [] as { key: string; body?: unknown }[],
    /** Held answer for the PUT, when a test wants to look between the add and the edit. */
    holdPut: null as null | Promise<void>,
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (s.offline) throw new TypeError("Failed to fetch");
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    s.calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (key === "GET /api/me") return json(alex);
    if (key === "GET /api/state") return json(peopleState);
    if (key === "GET /api/plan/draft") {
      const source = emptyPlanSource();
      source.budget = { ...source.budget, present: true, rows: s.rows.map((r) => r.row) };
      return json({ source, version: 1, unpublished: 0, budgetIds: s.rows.map((r) => r.id) } as unknown as DraftAnswer);
    }
    if (key === "POST /api/plan/budget") {
      const id = 17 + s.rows.length;
      s.rows.push({ id, row: (JSON.parse(String(init?.body)) as { data: Row }).data });
      return json({ id: String(id), updated_at: "2026-11-24T10:00:00Z", changed: true }, 201);
    }
    const m = /^(PUT|DELETE) \/api\/plan\/budget\/(\d+)$/.exec(key);
    if (m) {
      await s.holdPut;
      const row = s.rows.find((r) => String(r.id) === m[2]);
      if (!row) return json({ error: "no such row" }, 404);
      if (m[1] === "DELETE") s.rows = s.rows.filter((r) => r !== row);
      else row.row = (JSON.parse(String(init?.body)) as { data: Row }).data;
      return json({ updated_at: "2026-11-24T10:05:00Z", changed: true });
    }
    return json({ error: "not found" }, 404);
  }));
  return s;
}

const remember = () => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: alex, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(alex.email)}`, JSON.stringify({ state: peopleState, at: "2026-01-01T00:00:00Z" }));
};
const lunch: Row = { category: "food", name_en: "Lunch", est_local: "20" };
const stored = () => JSON.parse(localStorage.getItem(QUEUE) ?? "[]") as { id: string; kind: string; args: { op: PlanOp } }[];
const budgetCalls = (s: ReturnType<typeof worker>) => s.calls.filter((c) => c.key.includes("/api/plan/budget")).map((c) => c.key);

/** Online first (the draft is read), then the phone loses its signal. */
async function startThenGoOffline(s: ReturnType<typeof worker>) {
  remember();
  mount();
  await waitFor(() => expect(api.connection).toBe("online"));
  await act(async () => void (await loadDraft()));
  s.offline = true;
  await act(async () => void (await api.refresh()));
  await waitFor(() => expect(api.connection).toBe("offline"));
}
const goOnline = async (s: ReturnType<typeof worker>) => {
  s.offline = false;
  await act(async () => void (await api.refresh()));
};
/** What the person does: add the row, then open it from the list (keyed by its temporary id) to edit it, then to delete it. */
async function addEditDelete(opts: { edit: boolean; remove: boolean }) {
  let tmp = "";
  await act(async () => {
    const add: PlanOp = { type: "add-budget", tmp: "tmp-aaaaaa", row: lunch };
    tmp = add.tmp;
    await write(add);
  });
  const shownId = viewOf(draftState())?.budgetIds.at(-1);
  expect(shownId).toBe(tmp);
  if (opts.edit) await act(async () => void (await write({ type: "put", coll: "budget", key: shownId as string, row: { ...lunch, est_local: "25" } })));
  if (opts.remove) await act(async () => void (await write({ type: "delete", coll: "budget", key: shownId as string })));
  return tmp;
}

beforeEach(() => {
  installFixtureSettings();
  localStorage.clear();
  resetDraft();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a budget row added offline, then edited and deleted before it syncs (R3)", () => {
  it("the edit and the delete go out under the id the server gave the row, never the temporary one", async () => {
    const s = worker();
    await startThenGoOffline(s);
    const tmp = await addEditDelete({ edit: true, remove: true });
    expect(stored().map((w) => w.args.op.type)).toEqual(["add-budget", "put", "delete"]);
    await goOnline(s);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(budgetCalls(s)).toEqual(["POST /api/plan/budget", "PUT /api/plan/budget/17", "DELETE /api/plan/budget/17"]);
    expect(JSON.stringify(s.calls)).not.toContain(tmp);
    expect(s.rows).toEqual([]);
    expect(draftState().waiting).toEqual([]);
  });

  it("the same after a reload: the stored queue still names the temporary id until the add is acknowledged", async () => {
    const s = worker();
    await startThenGoOffline(s);
    const tmp = await addEditDelete({ edit: true, remove: false });
    // The page is reloaded with no signal: only storage is left.
    cleanup();
    resetDraft();
    mount();
    await waitFor(() => expect(api.connection).toBe("offline"));
    expect(stored().map((w) => w.args.op.type)).toEqual(["add-budget", "put"]);
    await goOnline(s);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(budgetCalls(s)).toEqual(["POST /api/plan/budget", "PUT /api/plan/budget/17"]);
    expect(JSON.stringify(s.calls)).not.toContain(tmp);
    expect(s.rows.map((r) => r.row.est_local)).toEqual(["25"]);
  });

  it("once the add is acknowledged, the stored edit already names the real id (what a reload would read)", async () => {
    const s = worker();
    await startThenGoOffline(s);
    await addEditDelete({ edit: true, remove: false });
    // The add goes, the edit is held at the server (a slow answer), and the page is reloaded meanwhile.
    const hold = deferred<void>();
    s.holdPut = hold.promise;
    await goOnline(s);
    await waitFor(() => expect(budgetCalls(s)).toContain("PUT /api/plan/budget/17"));
    expect(stored().map((w) => w.args.op.type)).toEqual(["put"]);
    expect(stored()[0].args.op).toMatchObject({ key: "17" });
    hold.resolve();
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(s.rows.map((r) => r.row.est_local)).toEqual(["25"]);
  });

  it("the draft's own waiting edit follows the rename: no second row appears while it waits", async () => {
    const s = worker();
    await startThenGoOffline(s);
    await addEditDelete({ edit: true, remove: false });
    const hold = deferred<void>();
    s.holdPut = hold.promise;
    await goOnline(s);
    await waitFor(() => expect(budgetCalls(s)).toContain("PUT /api/plan/budget/17"));
    const view = viewOf(draftState());
    expect(view?.budgetIds).toEqual(["17"]);
    expect(view?.source.budget.rows).toHaveLength(1);
    hold.resolve();
    await waitFor(() => expect(draftState().waiting).toEqual([]));
  });
});
