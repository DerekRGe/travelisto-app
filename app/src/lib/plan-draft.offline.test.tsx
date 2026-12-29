// @vitest-environment jsdom
/**
 * H.9 (audit A6, A7): two edits to one plan row made with no connection both reach the draft, and a PUT whose answer was lost is
 * answered as the success it was. The Worker is a stand-in `fetch` that keeps one row with its stamp, checks `base` as the Worker
 * does (a stale one is a 409 with the row as it is now), and, like an operation route, answers a key it has stored with the
 * first answer.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/shared/api";
import type { DraftAnswer } from "@/shared/plan/draft";
import { emptyPlanSource, type Row } from "@/shared/plan/source";
import { installFixtureSettings } from "@/test/trip-settings";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { draftState, loadDraft, type PlanOp, rebased, resetDraft, viewOf } from "./plan-draft";
import { usePlanWrite } from "./plan-writes";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex"], admin: true } as Me;
const QUEUE = (email: string) => `fx27:write-queue:v1:${encodeURIComponent(email)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const peopleState = (me: Me) => ({ me, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });
const S0 = "2026-11-24T10:00:00.000Z";

type Put = { key: string | null; base?: string; data: Row };
/** One restaurant row on the server. `offline`: every request fails like a lost connection. `loseNext`: the next PUT is stored, then its answer is lost. */
function server() {
  const s = {
    offline: false,
    loseNext: false,
    row: { id: "r-1", name_en: "One", area: "", status: "chosen" } as Row,
    stamp: S0,
    revision: 1,
    puts: [] as Put[],
    receipts: new Map<string, { body: string; answer: unknown }>(),
  };
  const draft = (): DraftAnswer => {
    const source = emptyPlanSource();
    source.items.restaurants = { ...source.items.restaurants, present: true, rows: [{ ...s.row }] };
    return { source, version: 1, unpublished: 0, stamps: { items: { "r-1": s.stamp } }, budgetIds: [] } as unknown as DraftAnswer;
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (s.offline) throw new TypeError("Failed to fetch");
    const route = `${init?.method ?? "GET"} ${String(url)}`;
    if (route === "GET /api/me") return json(alex);
    if (route === "GET /api/state") return json(peopleState(alex));
    if (route === "GET /api/plan/draft") return json(draft());
    if (route === "PUT /api/plan/items/r-1") {
      const key = new Headers(init?.headers).get("x-idempotency-key");
      const text = String(init?.body);
      const body = JSON.parse(text) as { data: Row; base?: string };
      s.puts.push({ key, base: body.base, data: body.data });
      // An operation: a key with a stored answer gets it back (the same request), or a refusal (another one).
      const seen = key ? s.receipts.get(key) : undefined;
      if (seen) return seen.body === text ? new Response(JSON.stringify(seen.answer), { status: 200, headers: { "content-type": "application/json", "x-idempotent-replay": "1" } }) : json({ error: "This idempotency key was used for another request" }, 409);
      if (body.base !== undefined && body.base !== s.stamp) return json({ error: "This row changed since you read it", current: { data: s.row, updated_at: s.stamp } }, 409);
      s.row = body.data;
      s.revision += 1;
      s.stamp = new Date(Date.parse(s.stamp) + 60_000).toISOString();
      const answer = { changed: true, updated_at: s.stamp, revision: s.revision };
      if (key) s.receipts.set(key, { body: text, answer });
      if (s.loseNext) {
        s.loseNext = false;
        throw new TypeError("Failed to fetch");
      }
      return json(answer);
    }
    return json({ error: "not found" }, 404);
  }));
  return s;
}

let api: PeopleApi;
let write: ReturnType<typeof usePlanWrite>;
function Probe() {
  api = usePeople();
  write = usePlanWrite();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const remember = () => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: alex, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(alex.email)}`, JSON.stringify({ state: peopleState(alex), at: "2026-01-01T00:00:00Z" }));
};
/** What the edit screen does when it is opened: the row as shown (waiting edits on top), and the stamp the server last gave it. */
const reopen = () => {
  const view = viewOf(draftState());
  const row = view?.source.items.restaurants.rows.find((r) => r.id === "r-1");
  return { row: { ...(row as Row) }, base: view?.stamps.items["r-1"] };
};
const save = async (row: Row, base: string | undefined) => {
  const op: PlanOp = { type: "put", coll: "restaurants", key: "r-1", row, ...(base ? { base } : {}) };
  await act(async () => void (await write(op)));
};
const backOnline = async (s: { offline: boolean }) => {
  s.offline = false;
  await act(async () => void (await api.refresh()));
};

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

describe("two offline edits to one row both survive (A6)", () => {
  it("save offline, reopen, save again: both are sent in order, the second based on the first's answer, and the draft has both", async () => {
    remember();
    const s = server();
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));

    s.offline = true;
    const first = reopen();
    expect(first.base).toBe(S0);
    await save({ ...first.row, name_en: "Two" }, first.base);
    await waitFor(() => expect(api.connection).toBe("offline"));
    // Reopened: the screen shows the first edit, read at the same stamp (the server has not seen it yet).
    const second = reopen();
    expect(second.row.name_en).toBe("Two");
    expect(second.base).toBe(S0);
    await save({ ...second.row, area: "Harbour" }, second.base);
    expect(draftState().waiting).toHaveLength(2);
    expect(viewOf(draftState())?.source.items.restaurants.rows[0]).toMatchObject({ name_en: "Two", area: "Harbour" });

    await backOnline(s);
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    // Both reached the server, in order, each with its own key; the second's base is the stamp the first one made.
    expect(s.puts.map((p) => p.base)).toEqual([S0, "2026-11-24T10:01:00.000Z"]);
    expect(new Set(s.puts.map((p) => p.key)).size).toBe(2);
    expect(s.puts.every((p) => p.key?.startsWith("w-"))).toBe(true);
    expect(s.row).toMatchObject({ name_en: "Two", area: "Harbour" });
    await waitFor(() => expect(viewOf(draftState())?.source.items.restaurants.rows[0]).toMatchObject({ name_en: "Two", area: "Harbour" }));
    expect(viewOf(draftState())?.stamps.items["r-1"]).toBe(s.stamp);
    // Nothing is left on the phone.
    expect(JSON.parse(localStorage.getItem(QUEUE(alex.email)) ?? "[]")).toEqual([]);
  });

  it("the chain survives a reload: the second edit, stored with the first's base, is sent with the first's answer", async () => {
    remember();
    const s = server();
    const at = new Date().toISOString();
    const op = (row: Row): PlanOp => ({ type: "put", coll: "restaurants", key: "r-1", row, base: S0 });
    // Two entries stored by an earlier copy of the page (QUEUE_VERSION 1, the shape before H.9: no `v`).
    localStorage.setItem(
      QUEUE(alex.email),
      JSON.stringify([
        { id: "w-h9-reload-0001", kind: "plan.write", args: { op: op({ ...s.row, name_en: "Two" }) }, user: "Alex", at },
        { id: "w-h9-reload-0002", kind: "plan.write", args: { op: op({ ...s.row, name_en: "Two", area: "Harbour" }) }, user: "Alex", at },
      ]),
    );
    mount();
    await act(async () => void (await loadDraft()));
    await waitFor(() => expect(s.puts).toHaveLength(2));
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    expect(s.puts.map((p) => [p.key, p.base])).toEqual([
      ["w-h9-reload-0001", S0],
      ["w-h9-reload-0002", "2026-11-24T10:01:00.000Z"],
    ]);
    expect(s.row).toMatchObject({ name_en: "Two", area: "Harbour" });
  });

  it("an edit made in another session in between still conflicts: neither queued edit overwrites it, and the draft shows it", async () => {
    remember();
    const s = server();
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));
    s.offline = true;
    const first = reopen();
    await save({ ...first.row, name_en: "Two" }, first.base);
    await waitFor(() => expect(api.connection).toBe("offline"));
    const second = reopen();
    await save({ ...second.row, area: "Harbour" }, second.base);
    // Someone else changes the row while this phone is offline.
    s.row = { ...s.row, name_en: "Theirs" };
    s.stamp = "2026-11-24T11:00:00.000Z";

    await backOnline(s);
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    expect(s.puts.map((p) => p.base)).toEqual([S0, S0]);
    expect(s.row.name_en).toBe("Theirs");
    await act(async () => void (await loadDraft()));
    expect(viewOf(draftState())?.source.items.restaurants.rows[0].name_en).toBe("Theirs");
  });
});

describe("a lost answer is not a conflict (A7)", () => {
  it("a PUT stored on the server whose answer never came is sent again with the same key and delivered, not refused", async () => {
    remember();
    const s = server();
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => void (await loadDraft()));
    s.loseNext = true;
    const first = reopen();
    await save({ ...first.row, name_en: "Two" }, first.base);
    await waitFor(() => expect(api.connection).toBe("offline"));
    expect(s.row.name_en).toBe("Two");
    expect(draftState().waiting).toHaveLength(1);

    await backOnline(s);
    await waitFor(() => expect(draftState().waiting).toHaveLength(0));
    // Sent twice, the same request each time (same key, same base): the second is answered with the first's success.
    expect(s.puts).toHaveLength(2);
    expect(s.puts[1].key).toBe(s.puts[0].key);
    expect(s.puts[1].base).toBe(S0);
    expect(s.revision).toBe(2);
    expect(viewOf(draftState())?.stamps.items["r-1"]).toBe(s.stamp);
    expect(viewOf(draftState())?.source.items.restaurants.rows[0].name_en).toBe("Two");
  });
});

describe("rebased: which later op follows the first one's answer", () => {
  const put = (base?: string, key = "r-1"): PlanOp => ({ type: "put", coll: "restaurants", key, row: { id: key }, ...(base ? { base } : {}) });
  const answer = { changed: true, updated_at: "T1", revision: 2 };
  it("the same row read at the same stamp takes the new stamp", () => {
    expect(rebased(put("T0"), put("T0"), answer)).toEqual(put("T1"));
    expect(rebased(put(), put(), answer)).toEqual(put("T1"));
  });
  it("another row, another kind, a later read, or no stamp in the answer is left as it is", () => {
    const later = put("T0", "r-2");
    expect(rebased(later, put("T0"), answer)).toBe(later);
    const readLater = put("T5");
    expect(rebased(readLater, put("T0"), answer)).toBe(readLater);
    const page: PlanOp = { type: "put-page", key: "r-1", data: {}, body: "", base: "T0" };
    expect(rebased(page, put("T0"), answer)).toBe(page);
    const same = put("T0");
    expect(rebased(same, put("T0"), { changed: false })).toBe(same);
    const del: PlanOp = { type: "delete", coll: "restaurants", key: "r-1" };
    expect(rebased(put("T0"), del, answer)).toEqual(put("T0"));
  });
  it("a day, a page and a note chain the same way", () => {
    const day: PlanOp = { type: "put-doc", coll: "days", key: "2027-02-08", data: {}, body: "a", base: "T0" };
    expect(rebased({ ...day, body: "b" }, day, answer)).toEqual({ ...day, body: "b", base: "T1" });
    const note: PlanOp = { type: "put-note", key: "n", body: "a", base: "T0" };
    expect(rebased(note, note, answer)).toEqual({ ...note, base: "T1" });
  });
});
