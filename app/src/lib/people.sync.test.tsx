// @vitest-environment jsdom
/**
 * Sync races in PeopleProvider, with deferred responses so each interleaving is exact:
 * H2 (outbox acks and stale queued puts), H3 (expiry keeps the outbox), M3 (refresh/mutation
 * reconciliation and account switches), M4 (429 retry and the failed-spend list).
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Comment, Expense, Me, NewExpense, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { toast } from "./toast";
import { fakeIdb, idbRows, installFakeIdb } from "@/test/fake-idb";
import { t } from "@/i18n";
import { tripSettings } from "@/shared/trip-settings";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const blair: Me = { ...alex, name: "Blair", email: "blair@example.com" };
const OUTBOX = (email: string) => `fx27:expense-outbox:v2:${encodeURIComponent(email)}`;
const state = (me: Me = alex, over: Partial<PeopleState> = {}): PeopleState => ({
  me, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [], ...over,
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const expired = () => ({ type: "opaqueredirect", ok: false, status: 0, headers: new Headers() }) as unknown as Response;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const body = (description: string): NewExpense => ({
  kind: "expense", paid_by: "Alex", amount: 10, currency: tripSettings().money.localCurrency, description, category: "food", date: "2026-11-08", split: ["Alex"],
});
const row = (id: string, description: string): Expense => ({ ...body(description), id, city: null, created_by: "Alex", created_at: "2026-11-08T01:00:00Z" });

type Handler = (init: RequestInit | undefined, call: number) => Response | Promise<Response>;
/** fetch routed by "METHOD /path"; records every call. */
function server(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown; headers: Headers }[] = [];
  const counts = new Map<string, number>();
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) });
    const h = routes[key];
    if (!h) return json({ error: "not found" }, 404);
    return h(init, n);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, count: (key: string) => counts.get(key) ?? 0, routes };
}

let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const storedOutbox = (email = alex.email) => JSON.parse(localStorage.getItem(OUTBOX(email)) ?? "[]") as { op: string; id: string; rev?: string; body?: NewExpense; failed?: unknown }[];
const seedOutbox = (ops: unknown[], email = alex.email) => localStorage.setItem(OUTBOX(email), JSON.stringify(ops));
const remember = (me: Me = alex) => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(me.email)}`, JSON.stringify({ state: state(me), at: "2026-01-01T00:00:00Z" }));
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("H2: outbox acknowledgments", () => {
  it("acknowledging an older queued edit keeps a newer edit queued while the request was pending (legacy ops without ids too)", async () => {
    seedOutbox([{ op: "put", id: "ex-aaaaaaaa", body: body("Old"), row: row("ex-aaaaaaaa", "Old") }]);
    const firstPut = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-aaaaaaaa": (_i, n) => {
        if (n === 1) return firstPut.promise;
        throw new TypeError("network down");
      },
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-aaaaaaaa")).toBe(1));

    let saved: Promise<unknown> = Promise.resolve();
    act(() => {
      saved = api.saveExpense(body("New"), "ex-aaaaaaaa");
    });
    firstPut.resolve(json(row("ex-aaaaaaaa", "Old")));
    await act(async () => {
      await saved;
    });

    await waitFor(() => expect(storedOutbox().map((o) => o.body?.description)).toEqual(["New"]));
    expect(storedOutbox()[0].rev).toBeTruthy();
    expect(api.expenses.find((e) => e.id === "ex-aaaaaaaa")?.description).toBe("New");
    expect(api.pendingExpenseIds.has("ex-aaaaaaaa")).toBe(true);
  });

  it("an older queued put never replays over a newer online save", async () => {
    seedOutbox([{ op: "put", id: "ex-bbbbbbbb", rev: "r-old", body: body("Old"), row: row("ex-bbbbbbbb", "Old") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      // The first flush fails (server hiccup), so the old edit stays queued.
      "PUT /api/expenses/ex-bbbbbbbb": (init, n) => (n === 1 ? json({ error: "boom" }, 500) : json(row("ex-bbbbbbbb", (JSON.parse(String(init?.body)) as NewExpense).description))),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-bbbbbbbb")).toBe(1));
    await waitFor(() => expect(api.connection).toBe("online"));

    await act(async () => {
      await api.saveExpense(body("New"), "ex-bbbbbbbb");
    });
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(storedOutbox()).toEqual([]));
    const puts = srv.calls.filter((c) => c.key === "PUT /api/expenses/ex-bbbbbbbb");
    expect((puts.at(-1)?.body as NewExpense).description).toBe("New");
  });
});

describe("H3: an expired sign-in keeps queued spends", () => {
  it.each([
    ["an Access login redirect", () => expired()],
    ["a 401", () => json({ error: "Unauthorized" }, 401)],
  ])("keeps the outbox and cache when a mutation meets %s, then syncs after signing in again", async (_, answer) => {
    remember();
    seedOutbox([{ op: "put", id: "ex-cccccccc", rev: "r-1", body: body("Taxi"), row: row("ex-cccccccc", "Taxi") }]);
    let signedIn = true;
    const srv = server({
      "GET /api/me": () => (signedIn ? json(alex) : answer()),
      "GET /api/state": () => (signedIn ? json(state()) : answer()),
      "PUT /api/expenses/ex-cccccccc": (_i, n) => (n === 1 ? json({ error: "boom" }, 503) : json(row("ex-cccccccc", "Taxi"))),
      // The vote waits in the write queue through the expired sign-in and is sent after signing in again.
      "PUT /api/votes/place-1": () => (signedIn ? json({ ok: true }) : answer()),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-cccccccc")).toBe(1));

    signedIn = false;
    await act(async () => {
      await api.vote("place-1", 2).catch(() => {});
    });
    await waitFor(() => expect(api.connection).toBe("signed-out"));
    expect(storedOutbox().map((o) => o.id)).toEqual(["ex-cccccccc"]);
    expect(localStorage.getItem("fx27:identity:v2")).not.toBeNull();
    expect(api.myName).toBe("Alex");
    expect(api.pendingExpenseIds.has("ex-cccccccc")).toBe(true);

    signedIn = true;
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(storedOutbox()).toEqual([]));
    expect(api.connection).toBe("online");
    await waitFor(() => expect(srv.count("PUT /api/votes/place-1")).toBe(2));
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(api.myVote("place-1")).toBe(2);
  });

  it("queues an online spend whose save meets an expired sign-in instead of losing it", async () => {
    let signedIn = true;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-dddddddd": () => (signedIn ? json(row("ex-dddddddd", "Lunch")) : expired()),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    signedIn = false;
    let result: { queued: boolean } | undefined;
    await act(async () => {
      result = await api.saveExpense(body("Lunch"), "ex-dddddddd");
    });
    expect(result?.queued).toBe(true);
    expect(storedOutbox().map((o) => o.id)).toEqual(["ex-dddddddd"]);
    expect(api.connection).toBe("signed-out");
  });
});

describe("M3: refresh and mutation reconciliation", () => {
  const confirmed: Comment = { id: "c-real", target_id: "h-1", user: "Alex", body: "Nice", created_at: "2026-10-01T00:00:00Z" };

  it("keeps the confirmed row when a refresh replaced the optimistic one before the mutation settled", async () => {
    const post = deferred<Response>();
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "POST /api/comments": () => post.promise,
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let added: Promise<unknown> = Promise.resolve();
    act(() => {
      added = api.addComment("h-1", "Nice");
    });
    await waitFor(() => expect(api.commentsFor("h-1")).toHaveLength(1));
    await act(async () => {
      await api.refresh(); // server state doesn't have it yet
    });
    expect(api.commentsFor("h-1")).toHaveLength(1); // still shown while pending
    post.resolve(json(confirmed));
    await act(async () => {
      await added;
    });
    expect(api.commentsFor("h-1").map((c) => c.id)).toEqual(["c-real"]);
  });

  it("a refresh that started before the mutation settled doesn't drop the confirmed row", async () => {
    let stateCalls = 0;
    const lateState = deferred<Response>();
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => (++stateCalls === 2 ? lateState.promise : json(state())),
      "POST /api/comments": () => json(confirmed),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let refreshing: Promise<void> = Promise.resolve();
    act(() => {
      refreshing = api.refresh();
    });
    await waitFor(() => expect(stateCalls).toBe(2));
    await act(async () => {
      await api.addComment("h-1", "Nice");
    });
    lateState.resolve(json(state())); // read before the comment was saved
    await act(async () => {
      await refreshing;
    });
    expect(api.commentsFor("h-1").map((c) => c.id)).toEqual(["c-real"]);
  });

  it.each([
    ["succeeds", (d: ReturnType<typeof deferred<Response>>) => d.resolve(json(confirmed))],
    ["fails", (d: ReturnType<typeof deferred<Response>>) => d.resolve(json({ error: "nope" }, 500))],
  ])("a late mutation response that %s after an account switch doesn't touch the new account's state", async (_, settle) => {
    let who = alex;
    const post = deferred<Response>();
    server({
      "GET /api/me": () => json(who),
      "GET /api/state": () => json(state(who)),
      "POST /api/comments": () => post.promise,
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let added: Promise<unknown> = Promise.resolve();
    act(() => {
      added = api.addComment("h-1", "Nice");
    });
    who = blair;
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(api.state?.me.email).toBe(blair.email));
    settle(post);
    await act(async () => {
      await added.catch(() => {});
    });
    expect(api.state?.me.email).toBe(blair.email);
    expect(api.commentsFor("h-1")).toEqual([]);
    const cached = JSON.parse(localStorage.getItem(`fx27:people-state:v2:${encodeURIComponent(blair.email)}`) ?? "null") as { state: PeopleState } | null;
    expect(cached?.state.comments ?? []).toEqual([]);
  });

  it("a late flush response after an account switch doesn't touch the new account", async () => {
    seedOutbox([{ op: "put", id: "ex-eeeeeeee", rev: "r-1", body: body("Taxi"), row: row("ex-eeeeeeee", "Taxi") }]);
    let who = alex;
    const put = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json(who),
      "GET /api/state": () => json(state(who)),
      "PUT /api/expenses/ex-eeeeeeee": () => put.promise,
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-eeeeeeee")).toBe(1));
    who = blair;
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(api.state?.me.email).toBe(blair.email));
    put.resolve(json(row("ex-eeeeeeee", "Taxi")));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(api.expenses).toEqual([]);
    // Alex's own queue is his to settle next time he signs in: untouched by Blair's session.
    expect(storedOutbox(blair.email)).toEqual([]);
  });
});

describe("M4: rate limits and permanent failures", () => {
  it("keeps a spend that met 429 and retries only after Retry-After", async () => {
    seedOutbox([{ op: "put", id: "ex-ffffffff", rev: "r-1", body: body("Tea"), row: row("ex-ffffffff", "Tea") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ffffffff": (_i, n) => (n === 1 ? json({ error: "Too many" }, 429, { "retry-after": "120" }) : json(row("ex-ffffffff", "Tea"))),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-ffffffff")).toBe(1));
    await waitFor(() => expect(api.connection).toBe("online"));
    expect(storedOutbox().map((o) => o.id)).toEqual(["ex-ffffffff"]);
    expect(api.failedExpenses).toEqual([]);

    await act(async () => {
      await api.refresh();
    });
    expect(srv.count("PUT /api/expenses/ex-ffffffff")).toBe(1); // too soon

    const t0 = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(t0 + 121_000);
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(storedOutbox()).toEqual([]));
    expect(srv.count("PUT /api/expenses/ex-ffffffff")).toBe(2);
  });

  it("keeps a permanently rejected spend in a failed list that can be retried or discarded", async () => {
    seedOutbox([
      { op: "put", id: "ex-gggggggg", rev: "r-1", body: body("Bad"), row: row("ex-gggggggg", "Bad") },
      { op: "put", id: "ex-hhhhhhhh", rev: "r-2", body: body("Also bad"), row: row("ex-hhhhhhhh", "Also bad") },
    ]);
    let accept = false;
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-gggggggg": () => (accept ? json(row("ex-gggggggg", "Bad")) : json({ error: "amount: too big" }, 400)),
      "PUT /api/expenses/ex-hhhhhhhh": () => json({ error: "nope" }, 422),
    });
    mount();
    await waitFor(() => expect(api.failedExpenses.map((f) => f.id).sort()).toEqual(["ex-gggggggg", "ex-hhhhhhhh"]));
    expect(api.failedExpenses.find((f) => f.id === "ex-gggggggg")?.error).toMatch(/too big/);
    expect(storedOutbox()).toHaveLength(2); // still on the phone
    expect(api.pendingExpenseIds.size).toBe(0);
    expect(api.expenses).toEqual([]); // not counted until it's on the server

    accept = true;
    await act(async () => {
      await api.retryFailedExpense(api.failedExpenses.find((f) => f.id === "ex-gggggggg")!.rev);
    });
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-gggggggg")).toBe(2));
    await waitFor(() => expect(storedOutbox().map((o) => o.id)).toEqual(["ex-hhhhhhhh"]));

    await act(async () => {
      await api.discardFailedExpense(api.failedExpenses[0].rev);
    });
    expect(storedOutbox()).toEqual([]);
    expect(api.failedExpenses).toEqual([]);
  });
});

describe("review fixes: what may forget an account", () => {
  const html403 = () => new Response("<html>Access denied (WAF)</html>", { status: 403, headers: { "content-type": "text/html" } });
  const cacheKeyOf = (email: string) => `fx27:people-state:v2:${encodeURIComponent(email)}`;

  it.each([
    ["an HTML 403 (a WAF block) on /api/me", { me: html403, state: () => json(state()) }],
    ["an HTML 403 on /api/state", { me: () => json(alex), state: html403 }],
    ["a JSON 403 without the not-on-trip code on /api/state", { me: () => json(alex), state: () => json({ error: "Forbidden" }, 403) }],
  ])("keeps the outbox and cache on %s", async (_, r) => {
    remember();
    seedOutbox([{ op: "put", id: "ex-iiiiiiii", rev: "r-1", body: body("Taxi"), row: row("ex-iiiiiiii", "Taxi") }]);
    server({ "GET /api/me": () => r.me(), "GET /api/state": () => r.state() });
    mount();
    await waitFor(() => expect(api.connection).toBe("offline"));
    expect(storedOutbox().map((o) => o.id)).toEqual(["ex-iiiiiiii"]);
    expect(localStorage.getItem(cacheKeyOf(alex.email))).not.toBeNull();
    expect(localStorage.getItem("fx27:identity:v2")).not.toBeNull();
  });

  it("forgets the account only on the worker's explicit not-on-trip 403", async () => {
    remember();
    seedOutbox([{ op: "put", id: "ex-jjjjjjjj", rev: "r-1", body: body("Taxi"), row: row("ex-jjjjjjjj", "Taxi") }]);
    server({ "GET /api/me": () => json({ error: "Forbidden: unknown traveler", code: "not_on_trip" }, 403) });
    mount();
    await waitFor(() => expect(api.connection).toBe("signed-out"));
    await waitFor(() => expect(localStorage.getItem(OUTBOX(alex.email))).toBeNull());
    expect(localStorage.getItem(cacheKeyOf(alex.email))).toBeNull();
  });

  it("drops an /api/state answer for another account and refreshes again, keeping the outbox", async () => {
    seedOutbox([{ op: "put", id: "ex-kkkkkkkk", rev: "r-1", body: body("Taxi"), row: row("ex-kkkkkkkk", "Taxi") }]);
    let stateCalls = 0;
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => (++stateCalls === 1 ? json(state(blair)) : json(state())),
      "PUT /api/expenses/ex-kkkkkkkk": () => json({ error: "boom" }, 503),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    expect(api.state?.me.email).toBe(alex.email);
    expect(stateCalls).toBe(2);
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-kkkkkkkk")).toBe(1));
    expect(storedOutbox().map((o) => o.id)).toEqual(["ex-kkkkkkkk"]);
  });

  it("clears the traveler's cached prices and outbox when the same account becomes family", async () => {
    remember();
    seedOutbox([{ op: "put", id: "ex-llllllll", rev: "r-1", body: body("Taxi"), row: row("ex-llllllll", "Taxi") }]);
    server({ "GET /api/me": () => json({ ...alex, role: "family" }) });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await waitFor(() => expect(localStorage.getItem(OUTBOX(alex.email))).toBeNull());
    expect(localStorage.getItem(cacheKeyOf(alex.email))).toBeNull();
  });
});

describe("review fixes: preview read-only and rate limits", () => {
  it("stops flushing on a preview_read_only 403 without marking anything failed", async () => {
    seedOutbox([
      { op: "put", id: "ex-mmmmmmmm", rev: "r-1", body: body("A"), row: row("ex-mmmmmmmm", "A") },
      { op: "put", id: "ex-nnnnnnnn", rev: "r-2", body: body("B"), row: row("ex-nnnnnnnn", "B") },
    ]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-mmmmmmmm": () => json({ error: "Previews are read-only", code: "preview_read_only" }, 403),
      "PUT /api/expenses/ex-nnnnnnnn": () => json(row("ex-nnnnnnnn", "B")),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-mmmmmmmm")).toBe(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(srv.count("PUT /api/expenses/ex-nnnnnnnn")).toBe(0);
    expect(api.failedExpenses).toEqual([]);
    expect(storedOutbox().map((o) => [o.id, !!o.failed])).toEqual([["ex-mmmmmmmm", false], ["ex-nnnnnnnn", false]]);
  });

  it("an HTML (non-worker) 4xx during a flush is retried later, not marked failed", async () => {
    seedOutbox([{ op: "put", id: "ex-oooooooo", rev: "r-1", body: body("A"), row: row("ex-oooooooo", "A") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-oooooooo": () => new Response("<html>blocked</html>", { status: 403, headers: { "content-type": "text/html" } }),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-oooooooo")).toBe(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(api.failedExpenses).toEqual([]);
    expect(api.pendingExpenseIds.has("ex-oooooooo")).toBe(true);
  });

  it("a 429 on /api/state keeps the live state and stays online", async () => {
    let limited = false;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => (limited ? json({ error: "slow down" }, 429, { "retry-after": "30" }) : json(state(alex, { comments: [{ id: "c-1", target_id: "h-1", user: "Alex", body: "hi", created_at: "2026-10-01T00:00:00Z" }] }))),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    limited = true;
    await act(async () => {
      await api.refresh();
    });
    expect(api.connection).toBe("online");
    expect(api.commentsFor("h-1")).toHaveLength(1);
  });

  it("a direct save that meets 429 is queued and not resent before Retry-After", async () => {
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-pppppppp": () => json({ error: "slow down" }, 429, { "retry-after": "120" }),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let res: { queued: boolean } | undefined;
    await act(async () => {
      res = await api.saveExpense(body("Tea"), "ex-pppppppp");
    });
    expect(res?.queued).toBe(true);
    await act(async () => {
      await api.refresh();
    });
    expect(srv.count("PUT /api/expenses/ex-pppppppp")).toBe(1);
  });
});

describe("review fixes: several tabs share one outbox", () => {
  let tabA: PeopleApi;
  let tabB: PeopleApi;
  function A() {
    tabA = usePeople();
    return null;
  }
  function B() {
    tabB = usePeople();
    return null;
  }

  it("gives legacy ops the same revision in every tab, and neither tab overwrites the other's saves", async () => {
    remember();
    seedOutbox([{ op: "put", id: "ex-qqqqqqqq", body: body("Legacy"), row: row("ex-qqqqqqqq", "Legacy") }]);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    render(<PeopleProvider><A /></PeopleProvider>);
    await waitFor(() => expect(tabA.connection).toBe("offline"));
    const revAfterA = storedOutbox()[0].rev;
    render(<PeopleProvider><B /></PeopleProvider>);
    await waitFor(() => expect(tabB.connection).toBe("offline"));
    expect(storedOutbox()[0].rev).toBe(revAfterA);
    expect(revAfterA).toBeTruthy();

    await act(async () => {
      await tabA.saveExpense(body("From A"), "ex-aaaaaaa1");
    });
    await act(async () => {
      await tabB.saveExpense(body("From B"), "ex-bbbbbbb1");
    });
    expect(storedOutbox().map((o) => o.id).sort()).toEqual(["ex-aaaaaaa1", "ex-bbbbbbb1", "ex-qqqqqqqq"]);
  });
});

describe("review fixes: refused spends show friendly copy", () => {
  it("keeps the status, so the Spend page can say why in the viewer's language", async () => {
    const { friendlyStatus } = await import("./people");
    const { t } = await import("@/i18n");
    seedOutbox([{ op: "put", id: "ex-rrrrrrrr", rev: "r-1", body: body("Bad"), row: row("ex-rrrrrrrr", "Bad") }]);
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-rrrrrrrr": () => json({ error: "amount: Number must be less than 1000000" }, 400),
    });
    mount();
    await waitFor(() => expect(api.failedExpenses).toHaveLength(1));
    expect(api.failedExpenses[0].status).toBe(400);
    expect(friendlyStatus(api.failedExpenses[0].status)).toBe(t.people.errors.rejected);
  });
});

describe("last round: traveler -> family and other tabs' flushes", () => {
  it("an in-flight flush can't write the traveler's queue back after a switch to family on the same email", async () => {
    seedOutbox([
      { op: "put", id: "ex-sssssss1", rev: "r-1", body: body("A"), row: row("ex-sssssss1", "A") },
      { op: "put", id: "ex-sssssss2", rev: "r-2", body: body("B"), row: row("ex-sssssss2", "B") },
    ]);
    let role: "traveler" | "family" = "traveler";
    const put = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json({ ...alex, role }),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-sssssss1": () => put.promise,
      "PUT /api/expenses/ex-sssssss2": () => json(row("ex-sssssss2", "B")),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-sssssss1")).toBe(1));
    role = "family";
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(localStorage.getItem(OUTBOX(alex.email))).toBeNull());
    put.resolve(json(row("ex-sssssss1", "A")));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(localStorage.getItem(OUTBOX(alex.email))).toBeNull();
    expect(srv.count("PUT /api/expenses/ex-sssssss2")).toBe(0);
  });

  it("retries shortly when another tab holds the flush lock, so a spend saved meanwhile isn't stuck", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      seedOutbox([{ op: "put", id: "ex-ttttttt1", rev: "r-1", body: body("A"), row: row("ex-ttttttt1", "A") }]);
      let held = true;
      const request = vi.fn(async (_name: string, opts: unknown, cb?: (lock: unknown) => Promise<unknown>) => {
        const fn = (typeof opts === "function" ? opts : cb) as (lock: unknown) => Promise<unknown>;
        const ifAvailable = typeof opts === "object" && (opts as { ifAvailable?: boolean }).ifAvailable;
        return fn(ifAvailable && held ? null : {});
      });
      vi.stubGlobal("navigator", { ...navigator, locks: { request } });
      const srv = server({
        "GET /api/me": () => json(alex),
        "GET /api/state": () => json(state()),
        "PUT /api/expenses/ex-ttttttt1": () => json(row("ex-ttttttt1", "A")),
      });
      mount();
      await vi.waitFor(() => expect(request.mock.calls.some(([name]) => String(name).startsWith("fx27:outbox-flush"))).toBe(true));
      expect(srv.count("PUT /api/expenses/ex-ttttttt1")).toBe(0);
      held = false; // the other tab finished
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await vi.waitFor(() => expect(srv.count("PUT /api/expenses/ex-ttttttt1")).toBe(1));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("account switches and direct expense writes", () => {
  it("a replayed old deletion keeps a row recreated by a newer write", async () => {
    seedOutbox([{ op: "delete", id: "ex-77777777", rev: "r-old-delete" }]);
    const recreated = row("ex-77777777", "Recreated");
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [recreated] })),
      "DELETE /api/expenses/ex-77777777": () => json({ ok: true, replayed: true, row: recreated }),
    });
    mount();
    await waitFor(() => expect(srv.count("DELETE /api/expenses/ex-77777777")).toBe(1));
    await waitFor(() => expect(storedOutbox()).toEqual([]));
    expect(api.expenses.find((e) => e.id === recreated.id)?.description).toBe("Recreated");
    expect(srv.calls.find((c) => c.key === "DELETE /api/expenses/ex-77777777")?.headers.get("x-expense-revision")).toBe("r-old-delete");
  });

  it("a direct DELETE replay restores the current row returned by the worker", async () => {
    const recreated = row("ex-99999999", "Recreated");
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [recreated] })),
      "DELETE /api/expenses/ex-99999999": () => json({ ok: true, replayed: true, row: recreated }),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await api.deleteExpense(recreated.id); });
    expect(srv.count("DELETE /api/expenses/ex-99999999")).toBe(1);
    expect(api.expenses.find((e) => e.id === recreated.id)?.description).toBe("Recreated");
  });

  it("retrying a refused spend keeps its revision key", async () => {
    seedOutbox([{ op: "put", id: "ex-88888888", rev: "r-stable", body: body("Retry"), row: row("ex-88888888", "Retry"), failed: { at: "2026-10-01T00:00:00Z", status: 400, error: "refused" } }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-88888888": () => json(row("ex-88888888", "Retry")),
    });
    mount();
    await waitFor(() => expect(api.failedExpenses).toHaveLength(1));
    await act(async () => { await api.retryFailedExpense("r-stable"); });
    expect(srv.calls.find((c) => c.key === "PUT /api/expenses/ex-88888888")?.headers.get("x-expense-revision")).toBe("r-stable");
  });

  it.each(["save", "delete"])("does not send a %s that waited behind the old account's expense lock", async (kind) => {
    let who = alex;
    const first = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json(who),
      "GET /api/state": () => json(state(who)),
      "PUT /api/expenses/ex-uuuuuuuu": (_init, n) => n === 1 ? first.promise : json(row("ex-uuuuuuuu", "Second")),
      "DELETE /api/expenses/ex-uuuuuuuu": () => json({}),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let initial!: Promise<unknown>;
    act(() => { initial = api.saveExpense(body("First"), "ex-uuuuuuuu"); });
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-uuuuuuuu")).toBe(1));
    let waiting!: Promise<unknown>;
    act(() => { waiting = kind === "save" ? api.saveExpense(body("Second"), "ex-uuuuuuuu") : api.deleteExpense("ex-uuuuuuuu"); });
    who = blair;
    await act(async () => { await api.refresh(); });
    expect(api.state?.me.email).toBe(blair.email);
    first.resolve(json(row("ex-uuuuuuuu", "First")));
    await act(async () => { await Promise.allSettled([initial, waiting]); });
    expect(srv.count("PUT /api/expenses/ex-uuuuuuuu")).toBe(1);
    expect(srv.count("DELETE /api/expenses/ex-uuuuuuuu")).toBe(0);
    expect(api.expenses).toEqual([]);
  });

  it("does not send a waiting save after the same account becomes family", async () => {
    let role: "traveler" | "family" = "traveler";
    const first = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json({ ...alex, role }),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-33333333": (_init, n) => n === 1 ? first.promise : json(row("ex-33333333", "Second")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let initial!: Promise<unknown>;
    act(() => { initial = api.saveExpense(body("First"), "ex-33333333"); });
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-33333333")).toBe(1));
    let waiting!: Promise<unknown>;
    act(() => { waiting = api.saveExpense(body("Second"), "ex-33333333"); });
    role = "family";
    await act(async () => { await api.refresh(); });
    first.resolve(json(row("ex-33333333", "First")));
    await act(async () => { await Promise.allSettled([initial, waiting]); });
    expect(srv.count("PUT /api/expenses/ex-33333333")).toBe(1);
    expect(api.state).toBeNull();
  });

  it("retires an older durable edit from another tab after a direct save succeeds", async () => {
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-vvvvvvvv": (init) => json(row("ex-vvvvvvvv", (JSON.parse(String(init?.body)) as NewExpense).description)),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    seedOutbox([{ op: "put", id: "ex-vvvvvvvv", rev: "r-other-tab", body: body("Old"), row: row("ex-vvvvvvvv", "Old") }]);
    await act(async () => { await api.saveExpense(body("New"), "ex-vvvvvvvv"); });
    expect(srv.count("PUT /api/expenses/ex-vvvvvvvv")).toBe(1);
    expect(storedOutbox()).toEqual([]);
    expect(api.expenses.find((e) => e.id === "ex-vvvvvvvv")?.description).toBe("New");
  });

  it("sends DELETE when a durable put exists but the local base lacks the server row", async () => {
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "DELETE /api/expenses/ex-44444444": () => json({}),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    // Another tab saved this row, then failed to remove its confirmed direct PUT from storage.
    seedOutbox([{ op: "put", id: "ex-44444444", rev: "r-confirmed", body: body("Saved"), row: row("ex-44444444", "Saved") }]);
    await act(async () => { await api.deleteExpense("ex-44444444"); });
    expect(srv.count("DELETE /api/expenses/ex-44444444")).toBe(1);
    expect(storedOutbox()).toEqual([]);
  });

  it("keeps a newer edit queued while a direct save is pending", async () => {
    const sent = deferred<Response>();
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-yyyyyyyy": () => sent.promise,
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let saving!: Promise<unknown>;
    act(() => { saving = api.saveExpense(body("Direct"), "ex-yyyyyyyy"); });
    await waitFor(() => expect(storedOutbox()[0]?.body?.description).toBe("Direct"));
    expect(api.failedExpenses).toEqual([]);
    seedOutbox([{ op: "put", id: "ex-yyyyyyyy", rev: "r-newer", body: body("Later"), row: row("ex-yyyyyyyy", "Later") }]);
    sent.resolve(json(row("ex-yyyyyyyy", "Direct")));
    await act(async () => { await saving; });
    expect(storedOutbox().map((o) => o.body?.description)).toEqual(["Later"]);
  });

  it("still sends a direct save when durable staging fails and nothing older is queued", async () => {
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-zzzzzzzz": () => json(row("ex-zzzzzzzz", "Direct")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    const errors = vi.spyOn(toast, "error");
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === OUTBOX(alex.email)) throw new Error("storage full");
      return original.call(this, key, value);
    });
    let result!: { queued: boolean };
    await act(async () => { result = await api.saveExpense(body("Direct"), "ex-zzzzzzzz"); });
    expect(result.queued).toBe(false);
    expect(srv.count("PUT /api/expenses/ex-zzzzzzzz")).toBe(1);
    expect(errors).not.toHaveBeenCalled();
    expect(api.expenses.find((e) => e.id === "ex-zzzzzzzz")?.description).toBe("Direct");
  });

  it("with storage failing, refuses a save over an older queued edit rather than let the older one replay later", async () => {
    seedOutbox([{ op: "put", id: "ex-olderold", rev: "r-older", body: body("Old"), row: row("ex-olderold", "Old") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-olderold": () => json({ error: "busy" }, 503),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-olderold")).toBe(1));
    const errors = vi.spyOn(toast, "error");
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === OUTBOX(alex.email)) throw new Error("storage lost");
      return original.call(this, key, value);
    });
    await act(async () => { await expect(api.saveExpense(body("New"), "ex-olderold")).rejects.toThrow("storage lost"); });
    expect(srv.count("PUT /api/expenses/ex-olderold")).toBe(1);
    expect(errors).toHaveBeenCalledWith(t.people.saveOfflineFailed);
    expect(storedOutbox().map((o) => o.body?.description)).toEqual(["Old"]);
  });

  it("doesn't prune another tab's fresh staged save, even when the server already matches it", async () => {
    const landed = row("ex-inflight", "Landed");
    server({ "GET /api/me": () => json(alex), "GET /api/state": () => json(state(alex, { expenses: [landed] })) });
    seedOutbox([{ op: "put", id: "ex-inflight", rev: "r-inflight", body: body("Landed"), row: landed, failed: { at: new Date().toISOString(), status: -1, error: "Direct save awaiting confirmation", awaiting: true, tab: "t-other" } }]);
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await api.refresh(); });
    expect(storedOutbox().map((o) => o.rev)).toEqual(["r-inflight"]);
  });

  it("re-queues a direct save whose staged copy another tab discarded, instead of losing it", async () => {
    const sent = deferred<Response>();
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-discard1": (_init, n) => n === 1 ? sent.promise : new Promise(() => {}),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let saving!: Promise<unknown>;
    act(() => { saving = api.saveExpense(body("Mine"), "ex-discard1"); });
    await waitFor(() => expect(storedOutbox()[0]?.body?.description).toBe("Mine"));
    // Another tab lists the staged copy as failed and discards it.
    seedOutbox([]);
    sent.resolve(json({ error: "busy" }, 503));
    let result!: { queued: boolean };
    await act(async () => { result = (await saving) as { queued: boolean }; });
    expect(result.queued).toBe(true);
    expect(storedOutbox().map((o) => [o.body?.description, !!o.failed])).toEqual([["Mine", false]]);
  });

  it("doesn't list another tab's fresh staged save as failed, but does once it's old", async () => {
    server({ "GET /api/me": () => json(alex), "GET /api/state": () => json(state()) });
    const staged = (at: string) => ({ op: "put", id: "ex-othertab", rev: "r-other", body: body("Theirs"), row: row("ex-othertab", "Theirs"), failed: { at, status: -1, error: "Direct save awaiting confirmation", awaiting: true, tab: "t-other" } });
    seedOutbox([staged(new Date().toISOString())]);
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    expect(api.failedExpenses).toEqual([]);
    seedOutbox([staged(new Date(Date.now() - 5 * 60_000).toISOString())]);
    await act(async () => { await api.refresh(); });
    expect(api.failedExpenses.map((f) => f.rev)).toEqual(["r-other"]);
  });

  it("drops a staged save the server already has (it landed, its answer was lost)", async () => {
    const landed = row("ex-landed01", "Landed");
    server({ "GET /api/me": () => json(alex), "GET /api/state": () => json(state(alex, { expenses: [landed] })) });
    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    seedOutbox([
      { op: "put", id: "ex-landed01", rev: "r-landed", body: body("Landed"), row: landed, failed: { at: old, status: -1, error: "Direct save awaiting confirmation", awaiting: true, tab: "t-gone" } },
      { op: "put", id: "ex-notyet01", rev: "r-notyet", body: body("Not yet"), row: row("ex-notyet01", "Not yet"), failed: { at: old, status: -1, error: "Direct save awaiting confirmation", awaiting: true, tab: "t-gone" } },
    ]);
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await waitFor(() => expect(storedOutbox().map((o) => o.rev)).toEqual(["r-notyet"]));
    expect(api.failedExpenses.map((f) => f.rev)).toEqual(["r-notyet"]);
  });

  it("a refused direct save keeps the older queued edit it replaced, in the failed list", async () => {
    seedOutbox([{ op: "put", id: "ex-keepold1", rev: "r-keep", body: body("Old"), row: row("ex-keepold1", "Old") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-keepold1": (_init, n) => n === 1 ? json({ error: "busy" }, 503) : json({ error: "invalid amount" }, 400),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-keepold1")).toBe(1));
    await act(async () => { await expect(api.saveExpense(body("New"), "ex-keepold1")).rejects.toThrow(); });
    expect(storedOutbox().map((o) => [o.body?.description, !!o.failed])).toEqual([["Old", true], ["New", true]]);
    expect(api.failedExpenses.map((f) => f.row?.description)).toEqual(["Old", "New"]);
  });

  it("retains only the confirmed write if cleanup fails after a direct save", async () => {
    seedOutbox([{ op: "put", id: "ex-22222222", rev: "r-old", body: body("Old"), row: row("ex-22222222", "Old") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-22222222": (init, n) => n === 1 ? json({ error: "busy" }, 503) : json(row("ex-22222222", (JSON.parse(String(init?.body)) as NewExpense).description)),
    });
    mount();
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-22222222")).toBe(1));
    const original = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key) {
      if (key === OUTBOX(alex.email)) throw new Error("storage failure");
      return original.call(this, key);
    });
    await act(async () => { await api.saveExpense(body("Confirmed"), "ex-22222222"); });
    expect(storedOutbox().map((o) => o.body?.description)).toEqual(["Confirmed"]);
    expect(storedOutbox()[0].failed).toBeTruthy();
    // The server shows exactly this write, so it isn't listed as failed (and isn't replayed).
    expect(api.failedExpenses).toEqual([]);
    expect(api.expenses.find((e) => e.id === "ex-22222222")?.description).toBe("Confirmed");
  });

  it("does not replay a staged write after its account changes mid-request", async () => {
    let who = alex;
    const first = deferred<Response>();
    const srv = server({
      "GET /api/me": () => json(who),
      "GET /api/state": () => json(state(who)),
      "PUT /api/expenses/ex-66666666": () => first.promise,
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let saving!: Promise<unknown>;
    act(() => { saving = api.saveExpense(body("Pending"), "ex-66666666"); });
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-66666666")).toBe(1));
    who = blair;
    await act(async () => { await api.refresh(); });
    first.resolve(json(row("ex-66666666", "Pending")));
    await act(async () => { await saving; });
    expect(storedOutbox()[0].failed).toBeTruthy();
    who = alex;
    await act(async () => { await api.refresh(); });
    expect(srv.count("PUT /api/expenses/ex-66666666")).toBe(1);
  });

  it("cannot replay a definitively refused direct save when marking its failure cannot be stored", async () => {
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-55555555": () => json({ error: "invalid amount" }, 400),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    const original = Storage.prototype.setItem;
    let writes = 0;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === OUTBOX(alex.email) && ++writes === 2) throw new Error("storage failure");
      return original.call(this, key, value);
    });
    await act(async () => { await expect(api.saveExpense(body("Rejected"), "ex-55555555")).rejects.toThrow(); });
    expect(storedOutbox()[0].failed).toBeTruthy();
    await act(async () => { await api.refresh(); });
    expect(srv.count("PUT /api/expenses/ex-55555555")).toBe(1);
  });

  it("hides the old traveler and suspends writes while the new account's state is loading", async () => {
    let who = alex;
    const nextState = deferred<Response>();
    let stateCalls = 0;
    const srv = server({
      "GET /api/me": () => json(who),
      "GET /api/state": () => ++stateCalls === 1 ? json(state(alex, { expenses: [row("ex-wwwwwwww", "Alex's")] })) : nextState.promise,
      "PUT /api/expenses/ex-xxxxxxxx": () => json(row("ex-xxxxxxxx", "Wrong")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    who = blair;
    let refreshing!: Promise<void>;
    act(() => { refreshing = api.refresh(); });
    await waitFor(() => expect(api.connection).toBe("loading"));
    expect(api.viewer?.email).toBe(blair.email);
    expect(api.state).toBeNull();
    expect(api.myName).toBeNull();
    expect(api.expenses).toEqual([]);
    await expect(api.saveExpense(body("Wrong"), "ex-xxxxxxxx")).rejects.toThrow();
    expect(srv.count("PUT /api/expenses/ex-xxxxxxxx")).toBe(0);
    nextState.resolve(json(state(blair)));
    await act(async () => { await refreshing; });
    expect(api.connection).toBe("online");
    expect(api.myName).toBe("Blair");
  });
});

describe("F09: a conflicted offline edit stays recoverable", () => {
  const conflicted = (code: string) => json({ error: "conflict", code }, 409);
  const flushOnline = async (routes: Record<string, Handler>, ops: unknown[]) => {
    seedOutbox(ops);
    server({ "GET /api/me": () => json(alex), "GET /api/state": () => json(state(alex, { expenses: [{ ...row("ex-conflict1", "Theirs"), version: 2 }] })), ...routes });
    mount();
    await waitFor(() => expect(api.failedExpenses).toHaveLength(1));
  };
  const op = (base: number) => ({ op: "put", id: "ex-conflict1", rev: "r-mine", base, body: body("Mine"), row: row("ex-conflict1", "Mine") });

  it("marks the edit as a conflict instead of retrying it, and other queued spends still send", async () => {
    await flushOnline(
      {
        "PUT /api/expenses/ex-conflict1": () => conflicted("expense_conflict"),
        "PUT /api/expenses/ex-other1234": () => json(row("ex-other1234", "Other")),
      },
      [op(1), { op: "put", id: "ex-other1234", rev: "r-other", base: 0, body: body("Other"), row: row("ex-other1234", "Other") }],
    );
    expect(api.failedExpenses[0]).toMatchObject({ id: "ex-conflict1", conflict: "changed" });
    await waitFor(() => expect(api.expenses.find((e) => e.id === "ex-conflict1")?.description).toBe("Theirs"));
    await waitFor(() => expect(api.expenses.some((e) => e.id === "ex-other1234")).toBe(true));
  });

  it("re-applies on top of the latest version as a new revision", async () => {
    const puts: { rev: string | null; base: string | null }[] = [];
    let n = 0;
    await flushOnline({
      "PUT /api/expenses/ex-conflict1": (init) => {
        const h = new Headers(init?.headers);
        puts.push({ rev: h.get("x-expense-revision"), base: h.get("x-expense-base-version") });
        return ++n === 1 ? conflicted("expense_conflict") : json({ ...row("ex-conflict1", "Mine"), version: 3 });
      },
    }, [op(1)]);
    await act(async () => { await api.resolveConflict(api.failedExpenses[0].rev, "mine"); });
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].base).toBe("2");
    expect(puts[1].rev).not.toBe("r-mine");
    await waitFor(() => expect(api.failedExpenses).toEqual([]));
  });

  it("taking the latest drops the edit and sends nothing more", async () => {
    let puts = 0;
    await flushOnline({ "PUT /api/expenses/ex-conflict1": () => { puts++; return conflicted("expense_conflict"); } }, [op(1)]);
    await act(async () => { await api.resolveConflict(api.failedExpenses[0].rev, "latest"); });
    expect(api.failedExpenses).toEqual([]);
    expect(puts).toBe(1);
  });

  it("an edit of a spend deleted elsewhere comes back only as a new spend, on request", async () => {
    let gone = false;
    const created: string[] = [];
    seedOutbox([op(1)]);
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [] })),
      "PUT /api/expenses/ex-conflict1": () => { gone = true; return conflicted("expense_deleted"); },
    });
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT" && String(url) !== "/api/expenses/ex-conflict1") {
        created.push(String(url));
        return json({ ...row(String(url).split("/").pop()!, "Mine"), version: 1 });
      }
      return realFetch(url, init);
    });
    mount();
    await waitFor(() => expect(api.failedExpenses[0]).toMatchObject({ conflict: "deleted" }));
    expect(gone).toBe(true);
    await act(async () => { await api.resolveConflict(api.failedExpenses[0].rev, "mine"); });
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).not.toContain("ex-conflict1");
  });

  it("a delete that finds the spend already deleted just finishes", async () => {
    seedOutbox([{ op: "delete", id: "ex-conflict1", rev: "r-del", base: 1 }]);
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [] })),
      "DELETE /api/expenses/ex-conflict1": () => conflicted("expense_deleted"),
    });
    mount();
    await waitFor(() => expect(localStorage.getItem(OUTBOX(alex.email)) ?? "[]").toBe("[]"));
    expect(api.failedExpenses).toEqual([]);
  });

  it("sends the row's version as the base version of a direct edit", async () => {
    const seen: (string | null)[] = [];
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [{ ...row("ex-conflict1", "Theirs"), version: 7 }] })),
      "PUT /api/expenses/ex-conflict1": (init) => { seen.push(new Headers(init?.headers).get("x-expense-base-version")); return json({ ...row("ex-conflict1", "Edited"), version: 8 }); },
    });
    mount();
    await waitFor(() => expect(api.expenses).toHaveLength(1));
    await act(async () => { await api.saveExpense(body("Edited"), "ex-conflict1"); });
    expect(seen).toEqual(["7"]);
  });
});

describe("F09: no false conflict after one of our own writes", () => {
  const body2 = (d: string) => body(d);
  const headersOf = (init?: RequestInit) => new Headers(init?.headers);

  it("reads the base after the earlier write of the same spend has finished", async () => {
    const first = deferred<Response>();
    const bases: (string | null)[] = [];
    let n = 0;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [{ ...row("ex-sameone1", "Start"), version: 3 }] })),
      "PUT /api/expenses/ex-sameone1": (init) => {
        bases.push(headersOf(init).get("x-expense-base-version"));
        return ++n === 1 ? first.promise : json({ ...row("ex-sameone1", "Two"), version: 5 });
      },
    });
    mount();
    await waitFor(() => expect(api.expenses).toHaveLength(1));
    let one!: Promise<unknown>, two!: Promise<unknown>;
    act(() => {
      one = api.saveExpense(body2("One"), "ex-sameone1");
      two = api.saveExpense(body2("Two"), "ex-sameone1");
    });
    await waitFor(() => expect(bases).toEqual(["3"]));
    first.resolve(json({ ...row("ex-sameone1", "One"), version: 4 }));
    await act(async () => { await Promise.all([one, two]); });
    expect(bases).toEqual(["3", "4"]);
  });

  const lostCreate = () => ({ sent: [] as { key: string; rev: string | null; base: string | null }[] });

  it("lost create then edit: the edit waits behind it and starts from what landed", async () => {
    const t0 = lostCreate();
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex)),
      "PUT /api/expenses/ex-lostone1": (init) => {
        const h = headersOf(init);
        t0.sent.push({ key: "PUT", rev: h.get("x-expense-revision"), base: h.get("x-expense-base-version") });
        if (t0.sent.length === 1) throw new TypeError("network lost after the server applied it");
        return json({ ...row("ex-lostone1", String((JSON.parse(String(init?.body)) as NewExpense).description)), version: t0.sent.length === 2 ? 1 : 2 });
      },
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await api.saveExpense(body2("Created"), "ex-lostone1"); });
    await act(async () => { await api.refresh(); });
    await act(async () => { await api.saveExpense(body2("Edited"), "ex-lostone1"); });
    await waitFor(() => expect(t0.sent).toHaveLength(3));
    expect(t0.sent[1].rev).toBe(t0.sent[0].rev); // the create is replayed, not dropped
    expect(t0.sent[2].base).toBe("1");
    await waitFor(() => expect(api.failedExpenses).toEqual([]));
  });

  const uncertainThenEdit = async (answer: Expense) => {
    const seen: { rev: string | null; base: string | null }[] = [];
    seedOutbox([
      { op: "put", id: "ex-uncertain", rev: "r-maybe", base: 1, uncertain: true, body: body("Mine"), row: row("ex-uncertain", "Mine") },
      { op: "put", id: "ex-uncertain", rev: "r-next", base: 1, body: body("Next"), row: row("ex-uncertain", "Next") },
    ]);
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [{ ...row("ex-uncertain", "Start"), version: 1 }] })),
      "PUT /api/expenses/ex-uncertain": (init) => {
        const h = headersOf(init);
        seen.push({ rev: h.get("x-expense-revision"), base: h.get("x-expense-base-version") });
        return seen.length === 1 ? json(answer) : json({ ...row("ex-uncertain", "Next"), version: (answer.version ?? 0) + 1 });
      },
    });
    mount();
    await waitFor(() => expect(seen).toHaveLength(2));
    return seen;
  };

  it("uncertain write whose row matches: the edit behind it starts from what landed", async () => {
    const seen = await uncertainThenEdit({ ...row("ex-uncertain", "Mine"), version: 2 });
    expect(seen.map((x) => x.rev)).toEqual(["r-maybe", "r-next"]);
    expect(seen[1].base).toBe("2");
  });

  it("uncertain write whose row doesn't match: the edit keeps its old base, so a real conflict still shows", async () => {
    const seen = await uncertainThenEdit({ ...row("ex-uncertain", "Someone else"), version: 5 });
    expect(seen[1].base).toBe("1");
  });

  it("a later edit queues behind an uncertain write instead of replacing it", async () => {
    seedOutbox([{ op: "put", id: "ex-uncertain", rev: "r-maybe", base: 1, uncertain: true, body: body("Mine"), row: row("ex-uncertain", "Mine") }]);
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex, { expenses: [{ ...row("ex-uncertain", "Start"), version: 1 }] })),
      "PUT /api/expenses/ex-uncertain": () => { throw new TypeError("still no network"); },
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await api.saveExpense(body("Later"), "ex-uncertain"); });
    expect(storedOutbox().map((o) => [o.body?.description, !!(o as { uncertain?: boolean }).uncertain])).toEqual([["Mine", true], ["Later", expect.any(Boolean)]]);
  });

  it("lost create then delete: the delete starts from what landed", async () => {
    const puts: number[] = [];
    let deleteBase: string | null | undefined;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state(alex)),
      "PUT /api/expenses/ex-lostone2": () => {
        puts.push(1);
        if (puts.length === 1) throw new TypeError("network lost after the server applied it");
        return json({ ...row("ex-lostone2", "Created"), version: 1 });
      },
      "DELETE /api/expenses/ex-lostone2": (init) => { deleteBase = headersOf(init).get("x-expense-base-version"); return json({ ok: true }); },
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await api.saveExpense(body2("Created"), "ex-lostone2"); });
    await act(async () => { await api.refresh(); });
    await act(async () => { await api.deleteExpense("ex-lostone2"); });
    await waitFor(() => expect(deleteBase).toBe("1"));
    await waitFor(() => expect(api.failedExpenses).toEqual([]));
  });
});

describe("F01: whose journal posts go when a family member signs in", () => {
  const family = (email: string): Me => ({ ...alex, email, role: "family" });
  const seedPosts = (...owners: string[]) =>
    new Promise<void>((done) => {
      const r = fakeIdb.open("fx27-journal", 2) as unknown as { result: { createObjectStore(n: string, o: object): void; transaction(): { objectStore(n: string): { put(v: object): void }; oncomplete: () => void } }; onupgradeneeded: () => void; onsuccess: () => void };
      r.onupgradeneeded = () => {
        r.result.createObjectStore("posts", { keyPath: "id" });
        r.result.createObjectStore("compositions", { keyPath: "owner" });
      };
      r.onsuccess = () => {
        const t = r.result.transaction();
        owners.forEach((owner, i) => t.objectStore("posts").put({ id: `post-${i}`, owner, body: "waiting", photos: [] }));
        t.oncomplete = () => done();
      };
    });
  const owners = () => idbRows<{ owner: string }>("fx27-journal", "posts").map((p) => p.owner);

  it("a different traveler's waiting posts stay when a family member signs in on that phone", async () => {
    installFakeIdb();
    await seedPosts(alex.email);
    remember(alex);
    server({ "GET /api/me": () => json(family("mum@example.com")) });
    mount();
    await waitFor(() => expect(api.isFamily).toBe(true));
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
    expect(owners()).toEqual([alex.email]);
  });

  it("the same account becoming family loses its own", async () => {
    installFakeIdb();
    await seedPosts(alex.email);
    remember(alex);
    server({ "GET /api/me": () => json(family(alex.email)) });
    mount();
    await waitFor(() => expect(owners()).toEqual([]));
  });
});
