// @vitest-environment jsdom
/**
 * The outbox when IndexedDB misbehaves the way iOS Safari's does after the app was in the background
 * ("Connection to Indexed Database server lost"): online saves still go through, the connection is
 * reopened once, and queued spends are never left looking pending while no flush can send them.
 */
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Expense, Me, NewExpense, PeopleState } from "@/shared/api";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { toast } from "./toast";
import { t } from "@/i18n";
import { tripSettings } from "@/shared/trip-settings";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const OUTBOX = `fx27:expense-outbox:v2:${encodeURIComponent(alex.email)}`;
const state = (over: Partial<PeopleState> = {}): PeopleState => ({
  me: alex, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [], ...over,
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const body = (description: string): NewExpense => ({
  kind: "expense", paid_by: "Alex", amount: 10, currency: tripSettings().money.localCurrency, description, category: "food", date: "2026-11-08", split: ["Alex"],
});
const row = (id: string, description: string): Expense => ({ ...body(description), id, city: null, created_by: "Alex", created_at: "2026-11-08T01:00:00Z" });

function server(routes: Record<string, (init: RequestInit | undefined, n: number) => Response | Promise<Response>>) {
  const counts = new Map<string, number>();
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    const h = routes[key];
    return h ? h(init, n) : json({ error: "not found" }, 404);
  }));
  return { count: (key: string) => counts.get(key) ?? 0 };
}

/**
 * A small in-memory IndexedDB. `broken()` decides, per connection, whether its transactions throw the
 * WebKit "connection lost" error; `opens` counts connections.
 */
/** Connections handed out, closed after each test so the app's cached connection doesn't outlive its fake. */
const connections: { onclose?: (() => void) | null }[] = [];
function fakeIdb(broken: (connection: number) => boolean) {
  const data = new Map<string, unknown>();
  /** loseCommit: the next transaction commits but reports an error (its success was lost). */
  const fake = { opens: 0, data, loseCommit: false };
  const later = (f: () => void) => setTimeout(f, 0);
  const request = <T,>(value: () => T) => {
    const req: { result?: T; onsuccess?: () => void; onerror?: () => void } = {};
    later(() => {
      req.result = value();
      req.onsuccess?.();
    });
    return req;
  };
  const indexedDB = {
    open: () => {
      const connection = ++fake.opens;
      const db: { onclose?: (() => void) | null; close: () => void; transaction: () => unknown } = {
        close: () => {},
        transaction: () => {
          if (broken(connection)) throw new DOMException("Connection to Indexed Database server lost. Refresh the page to try again", "UnknownError");
          const writes: (() => void)[] = [];
          const t: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error: null; abort: () => void; objectStore: () => unknown } = {
            error: null,
            abort: () => {
              aborted = true;
              later(() => t.onabort?.());
            },
            objectStore: () => ({
              get: (k: string) => {
                pendingReqs++;
                return request(() => {
                  pendingReqs--;
                  const v = data.get(k);
                  return v === undefined ? undefined : structuredClone(v);
                });
              },
              put: (v: unknown, k: string) => {
                writes.push(() => data.set(k, structuredClone(v)));
                return request(() => k);
              },
              delete: (k: string) => {
                writes.push(() => data.delete(k));
                return request(() => undefined);
              },
            }),
          };
          let aborted = false;
          let pendingReqs = 0;
          const finish = () => {
            if (aborted) return;
            if (pendingReqs > 0) return later(finish);
            for (const w of writes) w();
            if (fake.loseCommit && writes.length) {
              fake.loseCommit = false;
              return t.onerror?.();
            }
            t.oncomplete?.();
          };
          later(() => later(finish));
          return t;
        },
      };
      connections.push(db);
      const req: { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void; onerror?: () => void; onblocked?: () => void } = {};
      later(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };
  vi.stubGlobal("indexedDB", indexedDB);
  return fake;
}

let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  for (const db of connections.splice(0)) db.onclose?.();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("iOS Safari: IndexedDB connection lost", () => {
  it("an online save of a fresh spend still goes through when the connection is lost after a good read", async () => {
    let lost = false;
    const idb = fakeIdb(() => lost);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00001": () => json(row("ex-ios00001", "Dumplings")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    lost = true;
    const errors = vi.spyOn(toast, "error");
    const opensBefore = idb.opens;
    let result!: { queued: boolean };
    await act(async () => { result = await api.saveExpense(body("Dumplings"), "ex-ios00001"); });
    expect(result.queued).toBe(false);
    expect(srv.count("PUT /api/expenses/ex-ios00001")).toBe(1);
    expect(errors).not.toHaveBeenCalled();
    // It tried a fresh connection before giving up on staging.
    expect(idb.opens).toBeGreaterThan(opensBefore);
    expect(api.expenses.map((e) => e.description)).toEqual(["Dumplings"]);
  });

  it("reopens the connection once after it was lost, and stages normally", async () => {
    // The first connection is lost (backgrounded app); a reopened one works.
    const idb = fakeIdb((connection) => connection === 1);
    let release!: (r: Response) => void;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00002": () => new Promise<Response>((r) => { release = r; }),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let saving!: Promise<unknown>;
    act(() => { saving = api.saveExpense(body("Noodles"), "ex-ios00002"); });
    await waitFor(() => expect((idb.data.get(alex.email) as { rev: string }[] | undefined)?.length).toBe(1));
    release(json(row("ex-ios00002", "Noodles")));
    await act(async () => { await saving; });
    expect(idb.data.get(alex.email)).toEqual([]);
  });

  it("queued spends it can't read are listed as failed with retry, not shown as pending forever", async () => {
    let lost = true;
    const idb = fakeIdb(() => lost);
    // A queue only the fallback copy shows.
    localStorage.setItem(OUTBOX, JSON.stringify([{ op: "put", id: "ex-ios00003", rev: "r-queued", body: body("Tea"), row: row("ex-ios00003", "Tea") }]));
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00003": () => json(row("ex-ios00003", "Tea")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await waitFor(() => expect(api.failedExpenses.map((f) => f.rev)).toEqual(["r-queued"]));
    expect(api.pendingExpenseIds.size).toBe(0);
    expect(srv.count("PUT /api/expenses/ex-ios00003")).toBe(0);
    const { friendlyStatus } = await import("./people");
    const { t } = await import("@/i18n");
    expect(friendlyStatus(api.failedExpenses[0].status)).toBe(t.people.errors.storage);
    // Storage is back: retry sends it with its own revision, and the queue empties.
    lost = false;
    await act(async () => { await api.retryFailedExpense("r-queued"); });
    await waitFor(() => expect(srv.count("PUT /api/expenses/ex-ios00003")).toBe(1));
    await waitFor(() => expect(idb.data.get(alex.email)).toEqual([]));
    expect(api.failedExpenses).toEqual([]);
  });

  it("a flush that can't read the queue lists its pending spends as failed instead of leaving them pending", async () => {
    let lost = false;
    fakeIdb(() => lost);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00004": () => json({ error: "busy" }, 503),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    // Saved while online, but the server was busy: queued.
    await act(async () => { await api.saveExpense(body("Bus"), "ex-ios00004"); });
    expect(api.pendingExpenseIds.has("ex-ios00004")).toBe(true);
    lost = true;
    await act(async () => { await api.refresh(); });
    await waitFor(() => expect(api.failedExpenses.map((f) => f.id)).toEqual(["ex-ios00004"]));
    expect(api.pendingExpenseIds.size).toBe(0);
    expect(srv.count("PUT /api/expenses/ex-ios00004")).toBe(1);
  });

  it("refuses to send a correction of a queued spend it couldn't read, so the old one can't replay over it", async () => {
    const idb = fakeIdb(() => true);
    // W1, queued earlier: in IndexedDB (unreadable now) and in the fallback copy the UI shows.
    const w1 = { op: "put", id: "ex-ios00005", rev: "r-w1", body: body("W1"), row: row("ex-ios00005", "W1") };
    idb.data.set(alex.email, [w1]);
    localStorage.setItem(OUTBOX, JSON.stringify([w1]));
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00005": () => json(row("ex-ios00005", "W2")),
    });
    mount();
    await waitFor(() => expect(api.failedExpenses.map((f) => f.rev)).toEqual(["r-w1"]));
    const errors = vi.spyOn(toast, "error");
    // Corrected from the failed card: storage still refuses, so it isn't sent.
    await act(async () => { await expect(api.saveExpense(body("W2"), "ex-ios00005")).rejects.toThrow(); });
    expect(srv.count("PUT /api/expenses/ex-ios00005")).toBe(0);
    expect(errors).toHaveBeenCalledWith(t.people.saveOfflineFailed);
  });

  it("a tab that never read the queue doesn't send without staging (an op for that spend may be queued)", async () => {
    const idb = fakeIdb(() => true);
    idb.data.set(alex.email, [{ op: "put", id: "ex-ios00006", rev: "r-hidden", body: body("Hidden"), row: row("ex-ios00006", "Hidden") }]);
    const srv = server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00006": () => json(row("ex-ios00006", "New")),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => { await expect(api.saveExpense(body("New"), "ex-ios00006")).rejects.toThrow(); });
    expect(srv.count("PUT /api/expenses/ex-ios00006")).toBe(0);
  });

  it("a staging retry after a lost commit doesn't nest the write inside itself", async () => {
    const idb = fakeIdb(() => false);
    let release!: (r: Response) => void;
    server({
      "GET /api/me": () => json(alex),
      "GET /api/state": () => json(state()),
      "PUT /api/expenses/ex-ios00007": () => new Promise<Response>((r) => { release = r; }),
    });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    idb.loseCommit = true;
    let saving!: Promise<unknown>;
    act(() => { saving = api.saveExpense(body("Once"), "ex-ios00007"); });
    await waitFor(() => expect(release).toBeTypeOf("function"));
    const stored = idb.data.get(alex.email) as { rev: string; replaces?: unknown }[];
    expect(stored).toHaveLength(1);
    expect(stored[0].replaces).toBeUndefined();
    release(json({ error: "busy" }, 503));
    await act(async () => { await saving; });
  });
});
