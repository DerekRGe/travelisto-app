// @vitest-environment jsdom
/**
 * An Explore option added by hand is in the people layer's `explore_added` at once (src/shared/explore-added.ts), so its list shows it
 * before the server has answered, and on a phone with no signal: the plan write's `apply` puts it there, the queue keeps it through
 * a reload, and the write goes once, as a quick add, when there is a signal. The Worker is a stand-in `fetch`; no timers.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, PeopleState } from "@/shared/api";
import type { ExploreAdded } from "@/shared/explore-added";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource, type Row } from "@/shared/plan/source";
import { installFixtureSettings } from "@/test/trip-settings";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { loadDraft, resetDraft, type PlanOp } from "./plan-draft";
import { applyToExploreAdded, usePlanWrite } from "./plan-writes";

const noodles: Row = { id: "corner-noodles", status: "suggested", city: "lisbon", name_en: "Corner Noodles", tier: "local", lat: "41.4037", lng: "2.1745" };
const quickAdd = (row: Row = noodles, coll: "restaurants" | "hotels" = "restaurants"): PlanOp => ({ type: "put", coll, key: row.id, row, quickAdd: "quick-add:test" });
const base = { me: {} as Me, backlog: [], votes: [], comments: [], approvals: [], bookings: [], checklist: [] } as PeopleState;

describe("applyToExploreAdded: what a plan write changes of the hand-added options shown", () => {
  it("a quick add joins them, marked as waiting for its details, with its coordinates as numbers", () => {
    const s = applyToExploreAdded(base, quickAdd());
    expect(s.explore_added).toEqual([{ id: "corner-noodles", kind: "restaurant", details_coming: true, item: { ...noodles, lat: 41.4037, lng: 2.1745 } }]);
    expect(base.explore_added).toBeUndefined();
    expect(applyToExploreAdded(base, quickAdd({ ...noodles, id: "new-inn", name_en: "New Inn" }, "hotels")).explore_added?.[0].kind).toBe("hotel");
  });

  it("applied twice (after a reload, or when the answer is folded in) it is listed once", () => {
    expect(applyToExploreAdded(applyToExploreAdded(base, quickAdd()), quickAdd()).explore_added).toHaveLength(1);
  });

  it("a later edit of that row follows, keeping its mark; turned down, it leaves", () => {
    const filled: ExploreAdded = { id: "corner-noodles", kind: "restaurant", details_coming: false, item: { id: "corner-noodles", status: "suggested", name_en: "Corner Noodles" } };
    const edited = applyToExploreAdded({ ...base, explore_added: [filled] }, { type: "put", coll: "restaurants", key: "corner-noodles", row: { ...noodles, name_en: "Corner Noodle Bar" }, base: "s1" });
    expect(edited.explore_added).toMatchObject([{ details_coming: false, item: { name_en: "Corner Noodle Bar" } }]);
    const rejected = applyToExploreAdded(edited, { type: "put", coll: "restaurants", key: "corner-noodles", row: { ...noodles, status: "rejected", reason: "Added twice" }, base: "s2" });
    expect(rejected.explore_added).toEqual([]);
  });

  it("any other plan write changes nothing: an ordinary edit, a published option that only carries its mark, another table", () => {
    const marked = { ...base, explore_added: [{ id: "old-diner", kind: "restaurant", details_coming: true } as ExploreAdded] };
    expect(applyToExploreAdded(base, { type: "put", coll: "restaurants", key: "old-diner", row: { ...noodles, id: "old-diner" }, base: "s1" })).toBe(base);
    expect(applyToExploreAdded(marked, { type: "put", coll: "restaurants", key: "old-diner", row: { ...noodles, id: "old-diner" }, base: "s1" })).toBe(marked);
    expect(applyToExploreAdded(base, { type: "put", coll: "destinations", key: "dest-x", row: { id: "dest-x", status: "suggested", name_en: "X" }, quickAdd: "quick-add:x" })).toBe(base);
    expect(applyToExploreAdded(base, { type: "delete", coll: "places", key: "p1" })).toBe(base);
  });
});

// ---------- through the queue ----------

const alex: Me = { id: "acct-alex", name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex"], admin: true } as Me;
const QUEUE = `fx27:write-queue:v1:${encodeURIComponent(alex.email)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const peopleState = { me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] };

let api: PeopleApi;
let write: ReturnType<typeof usePlanWrite>;
function Probe() {
  api = usePeople();
  write = usePlanWrite();
  return null;
}
const mount = () =>
  render(
    <PeopleProvider>
      <Probe />
    </PeopleProvider>,
  );

/** The Worker: it stores a quick add once and then serves it in /api/state, as worker/plan/explore-added.ts does. */
function worker() {
  const s = { offline: false, added: [] as ExploreAdded[], puts: [] as { url: string; body: { quick_add?: boolean; data: Row }; key: string | null }[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (s.offline) throw new TypeError("Failed to fetch");
      const key = `${init?.method ?? "GET"} ${String(url)}`;
      if (key === "GET /api/me") return json(alex);
      if (key === "GET /api/state") return json({ ...peopleState, explore_added: s.added });
      if (key === "GET /api/plan/draft") return json({ source: emptyPlanSource(), version: 1, unpublished: 0, budgetIds: [] } as unknown as DraftAnswer);
      if (key.startsWith("PUT /api/plan/items/")) {
        const body = JSON.parse(String(init?.body)) as { quick_add?: boolean; data: Row };
        s.puts.push({ url: String(url), body, key: new Headers(init?.headers).get("x-idempotency-key") });
        s.added = [{ id: body.data.id, kind: "restaurant", details_coming: true, item: { id: body.data.id, status: "suggested", name_en: body.data.name_en, from: "server" } }];
        return json({ changed: true, updated_at: "2026-12-26T10:00:00.000Z", revision: 7 }, 201);
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return s;
}
const remember = () => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: alex, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(alex.email)}`, JSON.stringify({ state: peopleState, at: "2026-01-01T00:00:00Z" }));
};
const stored = () => JSON.parse(localStorage.getItem(QUEUE) ?? "[]") as { kind: string; args: { op: PlanOp } }[];
const shown = () => (api.state?.explore_added ?? []).map((e) => e.id);

async function startThenGoOffline(s: ReturnType<typeof worker>) {
  remember();
  mount();
  await waitFor(() => expect(api.connection).toBe("online"));
  await act(async () => void (await loadDraft()));
  s.offline = true;
  await act(async () => void (await api.refresh()));
  await waitFor(() => expect(api.connection).toBe("offline"));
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

describe("a quick add through the write queue", () => {
  it("online: it is shown at once and stays when the next sync brings the server's copy", async () => {
    const s = worker();
    remember();
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));
    let done: Awaited<ReturnType<typeof write>> | undefined;
    await act(async () => {
      done = await write(quickAdd());
    });
    expect(done?.queued).toBe(false);
    expect(shown()).toEqual(["corner-noodles"]);
    expect(s.puts).toHaveLength(1);
    expect(s.puts[0].body.quick_add).toBe(true);
    await act(async () => void (await api.refresh()));
    expect(shown()).toEqual(["corner-noodles"]);
    expect(api.state?.explore_added?.[0].item?.from).toBe("server");
  });

  it("with no signal: shown at once, kept through a reload, and sent once, with its key, when the signal is back", async () => {
    const s = worker();
    await startThenGoOffline(s);
    let done: Awaited<ReturnType<typeof write>> | undefined;
    await act(async () => {
      done = await write(quickAdd());
    });
    expect(done?.queued).toBe(true);
    expect(shown()).toEqual(["corner-noodles"]);
    expect(api.state?.explore_added?.[0]).toMatchObject({ details_coming: true, item: { name_en: "Corner Noodles", lat: 41.4037 } });
    expect(s.puts).toEqual([]);
    // The page is reloaded with no signal: only storage is left.
    cleanup();
    resetDraft();
    mount();
    await waitFor(() => expect(api.connection).toBe("offline"));
    await waitFor(() => expect(shown()).toEqual(["corner-noodles"]));
    expect(stored().map((w) => w.kind)).toEqual(["plan.write"]);
    s.offline = false;
    await act(async () => void (await api.refresh()));
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(s.puts).toHaveLength(1);
    expect(s.puts[0].key).toBeTruthy();
    await act(async () => void (await api.refresh()));
    expect(shown()).toEqual(["corner-noodles"]);
  });
});
