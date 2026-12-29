// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The people layer as the content hooks see it; tests change it between renders. */
const people = {
  current: {
    isTraveler: true,
    isFamily: false,
    me: { email: "blair@example.com" },
    viewer: { email: "blair@example.com", role: "traveler" },
    connection: "online",
    accountConfirmed: true,
    state: { bookings: [] },
  } as Record<string, unknown>,
};
vi.mock("./people", () => ({ useOptionalPeople: () => people.current, usePeople: () => people.current }));

const PUBLIC_V = "2026-10-12T00:00:00.000Z";
const bundle = (generatedAt = PUBLIC_V) => ({
  generatedAt,
  commit: "abc",
  trip: { start: "2026-11-08", end: "2026-11-21", travelers: ["Alex", "Blair", "Casey"], overviewHtml: "" },
  destinations: [],
  hotels: [],
  restaurants: [],
  shopping: [],
  experiences: [],
  transport: [],
  places: [],
  images: {},
  days: [],
  changesets: [],
  budget: { rows: [], summaryHtml: "" },
  pages: [],
});
const privatePlan = (generatedAt = PUBLIC_V) => ({
  generatedAt,
  budget: { rows: [{ id: "b1", category: "hotel", est_local: 1000 }], summaryHtml: "<p>notes</p>" },
  pages: [{ slug: "budget/summary", group: "budget", title: "Budget", order: 0, html: "<p>budget</p>", headings: [], tasks: [] }],
  fields: {},
});

type Answer = Response | Error | (() => Response | Error | Promise<Response>);
/** URL path → queued answers (the last one repeats). */
let answers: Record<string, Answer[]>;
const calls: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  people.current = { ...people.current, isTraveler: true, isFamily: false, connection: "online", accountConfirmed: true, me: { email: "blair@example.com" } };
  answers = { "/content/content.json": [json(bundle())], "/content/pages.json": [json([])], "/api/plan/private": [json(privatePlan())] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL(String(input), window.location.origin).pathname;
    calls.push(path);
    const queue = answers[path] ?? [new Response("", { status: 404 })];
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    const a = typeof next === "function" ? await next() : next;
    if (a instanceof Error) throw a;
    return a.clone();
  });
});
afterEach(() => vi.restoreAllMocks());

const load = () => import("./content");

describe("M7: the travelers' part of the plan has a visible state", () => {
  it("a failed private fetch is an error (not 'no data') and Retry recovers it", async () => {
    answers["/api/plan/private"] = [json({ error: "down" }, 503), json(privatePlan())];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("error"));
    expect(result.current.data?.budget.rows).toHaveLength(0);
    act(() => result.current.private.reload());
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
    expect(result.current.data?.budget.rows).toHaveLength(1);
  });

  it("recovers by itself when the connection comes back (same account)", async () => {
    answers["/api/plan/private"] = [new TypeError("Failed to fetch"), json(privatePlan())];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("error"));
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });

  it("retries after the people layer reconnects, without an identity change", async () => {
    people.current = { ...people.current, connection: "offline" };
    answers["/api/plan/private"] = [new TypeError("Failed to fetch"), json(privatePlan())];
    const { useContent } = await load();
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("error"));
    people.current = { ...people.current, connection: "online" };
    rerender();
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });

  it("is 'none' for a family member, never an error", async () => {
    people.current = { ...people.current, isTraveler: false, isFamily: true };
    answers["/api/plan/private"] = [json({ error: "travelers only" }, 403)];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await waitFor(() => expect(result.current.private.status).toBe("none"));
  });

  it("a device remembered as family doesn't ask for the private part at all", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "gran@example.com", role: "family" } }));
    people.current = { ...people.current, isTraveler: false, isFamily: true };
    answers["/api/plan/private"] = [json({ error: "travelers only" }, 403)];
    answers["/content/family.json"] = [json(bundle())];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("none"));
    expect(calls).not.toContain("/api/plan/private");
    localStorage.clear();
  });

  it("a private part from another build is refetched once, then flagged as a mismatch", async () => {
    const old = "2026-10-01T00:00:00.000Z";
    answers["/api/plan/private"] = [json(privatePlan(old))];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("mismatch"));
    expect(calls.filter((c) => c === "/api/plan/private")).toHaveLength(2);
    // Still shown (offline, an older copy beats nothing), but flagged.
    expect(result.current.data?.budget.rows).toHaveLength(1);
  });

  it("Retry on a mismatch refetches the older side, even when that's the public plan", async () => {
    const old = "2026-10-01T00:00:00.000Z";
    answers["/content/content.json"] = [json(bundle(old))];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("mismatch"));
    answers["/content/content.json"] = [json(bundle())];
    act(() => result.current.private.reload());
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });

  it("a mismatch clears when the connection comes back", async () => {
    const old = "2026-10-01T00:00:00.000Z";
    answers["/api/plan/private"] = [json(privatePlan(old))];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("mismatch"));
    await waitFor(() => expect(calls.filter((c) => c === "/api/plan/private")).toHaveLength(2));
    answers["/api/plan/private"] = [json(privatePlan())];
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });

  it("a mismatch that a refetch fixes is just ready", async () => {
    answers["/api/plan/private"] = [json(privatePlan("2026-10-01T00:00:00.000Z")), json(privatePlan())];
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });
});

describe("A4: the private part waits until the account is confirmed", () => {
  it("nothing is asked for before /api/me answers (start-up or a switch), then it loads", async () => {
    localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "blair@example.com", role: "traveler" } }));
    people.current = { ...people.current, connection: "loading", accountConfirmed: false };
    const { preloadContent, useContent } = await load();
    preloadContent();
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(calls).toContain("/content/content.json"));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).not.toContain("/api/plan/private");
    expect(result.current.private.status).toBe("loading");
    // /api/me confirmed; /api/state may still be loading.
    people.current = { ...people.current, accountConfirmed: true };
    rerender();
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
    expect(calls.filter((c) => c === "/api/plan/private")).toHaveLength(1);
    localStorage.clear();
  });

  it("proven offline counts as confirmed: the last copy is asked for", async () => {
    people.current = { ...people.current, connection: "offline" };
    const { useContent } = await load();
    const { result } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
  });

  it("while an account switch loads, what is in memory is not shown", async () => {
    const { useContent } = await load();
    const { result, rerender } = renderHook(() => useContent());
    await waitFor(() => expect(result.current.private.status).toBe("ready"));
    people.current = { ...people.current, me: { email: "casey@example.com" }, connection: "loading", accountConfirmed: false };
    rerender();
    expect(result.current.private.status).toBe("loading");
    expect(result.current.private.data).toBeNull();
  });
});

describe("M7: private pages don't hang on a skeleton", () => {
  it("a budget page whose private part failed shows an error with Retry", async () => {
    answers["/api/plan/private"] = [json({ error: "down" }, 503)];
    const { DocRoute } = await import("@/pages/DocPage");
    render(
      <MemoryRouter initialEntries={["/budget/summary"]}>
        <DocRoute />
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent(/costs and bookings/i);
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("M7: the budget page doesn't show 'no costs' when the costs didn't load", () => {
  it("shows the private error with Retry instead of the empty state", async () => {
    answers["/api/plan/private"] = [json({ error: "down" }, 503)];
    const { default: BudgetPage } = await import("@/pages/BudgetPage");
    const { CurrencyProvider } = await import("@/lib/currency");
    render(
      <MemoryRouter initialEntries={["/budget"]}>
        <CurrencyProvider>
          <BudgetPage />
        </CurrencyProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole("alert", {}, { timeout: 5000 })).toHaveTextContent(/costs and bookings/i);
    expect(screen.queryByText("No costs yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe("Bookings page while the costs are still loading", () => {
  it("shows the skeleton instead of bookings without prices", async () => {
    answers["/api/plan/private"] = [() => new Promise<Response>(() => {})];
    people.current = { ...people.current, bookingsFor: () => [], state: { bookings: [], attachments: [] }, attachments: [], emails: [], travelers: ["Alex", "Blair", "Casey"], prepCustom: [], prepOverrides: [], itemOwners: new Map(), isMe: () => false, isTicked: () => undefined };
    const { default: BookingsPage } = await import("@/pages/BookingsPage");
    const { container } = render(
      <MemoryRouter initialEntries={["/bookings"]}>
        <BookingsPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(container.querySelector("[aria-busy]")).not.toBeNull(), { timeout: 5000 });
    expect(screen.queryByRole("group", { name: "Bookings" })).toBeNull();
  });
});

describe("F02: the plan held in memory follows the account", () => {
  const remember = (role: string) => localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "a@b.c", role } }));
  afterEach(() => localStorage.clear());

  it("a family account loads the family file and no pages", async () => {
    remember("family");
    answers["/content/family.json"] = [json(bundle("family"))];
    const { preloadContent } = await load();
    preloadContent();
    await vi.waitFor(() => expect(calls).toContain("/content/family.json"));
    expect(calls).not.toContain("/content/content.json");
    expect(calls).not.toContain("/content/pages.json");
  });

  it("a known traveler's guides (pages.json) load after the plan without any screen asking, so they're kept offline", async () => {
    remember("traveler");
    const { preloadContent } = await load();
    preloadContent();
    await vi.waitFor(() => expect(calls).toContain("/content/pages.json"));
    expect(calls.indexOf("/content/content.json")).toBeLessThan(calls.indexOf("/content/pages.json"));
    const init = vi.mocked(fetch).mock.calls.find(([u]) => String(u).endsWith("/content/pages.json"))?.[1];
    expect(new Headers(init?.headers).get("x-content-role")).toBeNull();
  });

  it("no guides before the role is known; they load once it's confirmed as a traveler", async () => {
    localStorage.clear();
    const { preloadContent } = await load();
    const { notifyContentAudience } = await import("./content-urls");
    preloadContent();
    await vi.waitFor(() => expect(calls).toContain("/content/content.json"));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).not.toContain("/content/pages.json");
    remember("traveler");
    notifyContentAudience();
    await vi.waitFor(() => expect(calls).toContain("/content/pages.json"));
  });

  it("before the role is known, the request says so, and the service worker won't cache it", async () => {
    localStorage.clear();
    const { preloadContent } = await load();
    preloadContent();
    await vi.waitFor(() => expect(calls).toContain("/content/content.json"));
    const init = vi.mocked(fetch).mock.calls.find(([u]) => String(u).endsWith("/content/content.json"))?.[1];
    expect(new Headers(init?.headers).get("x-content-role")).toBe("unconfirmed");
  });

  it("a reset empties memory, and a slow answer from before it can't land", async () => {
    remember("traveler");
    let release!: (r: Response) => void;
    answers["/content/content.json"] = [() => new Promise<Response>((r) => (release = r)), json(bundle("new"))];
    const { preloadContent } = await load();
    const { resetContentResources } = await import("./content-urls");
    const { renderHook, waitFor: wait } = await import("@testing-library/react");
    const { useContent } = await load();
    preloadContent();
    await vi.waitFor(() => expect(release).toBeDefined());
    const old = release;
    resetContentResources();
    const h = renderHook(() => useContent());
    await wait(() => expect(h.result.current.data?.generatedAt).toBe("new"));
    old(json(bundle("old")));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.result.current.data?.generatedAt).toBe("new");
  });

  it("when the role is confirmed, the right file loads", async () => {
    localStorage.clear();
    answers["/content/family.json"] = [json(bundle("family"))];
    const { preloadContent } = await load();
    const { notifyContentAudience } = await import("./content-urls");
    preloadContent();
    await vi.waitFor(() => expect(calls).toContain("/content/content.json"));
    remember("family");
    notifyContentAudience();
    await vi.waitFor(() => expect(calls).toContain("/content/family.json"));
  });
});

describe("someone else published: an open page reads the plan again", () => {
  const remember = () => localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "a@b.c", role: "traveler" } }));
  afterEach(() => localStorage.clear());
  const contentFetches = () => calls.filter((p) => p === "/content/content.json").length;

  it("a newer publish time from /api/state refetches the plan once; the same or an older one does nothing", async () => {
    remember();
    const LATER = "2026-10-13T02:33:17.910Z";
    answers["/content/content.json"] = [json(bundle()), json(bundle(LATER))];
    const { preloadContent } = await load();
    const { notePlanPublished } = await import("./content-urls");
    preloadContent();
    await vi.waitFor(() => expect(contentFetches()).toBe(1));
    notePlanPublished(PUBLIC_V);
    notePlanPublished("2026-10-11T00:00:00.000Z");
    await new Promise((r) => setTimeout(r, 20));
    expect(contentFetches(), "the page already has this version").toBe(1);
    notePlanPublished(LATER);
    await vi.waitFor(() => expect(contentFetches()).toBe(2));
    // The same publish again (the next poll) is not fetched again, even if a cache were to keep answering with the old copy.
    notePlanPublished(LATER);
    await new Promise((r) => setTimeout(r, 20));
    expect(contentFetches()).toBe(2);
  });
});

describe("Q.12: a published version is marked seen only once its plan was adopted", () => {
  const LATER = "2026-10-13T02:33:17.910Z";
  const remember = () => localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: { email: "a@b.c", role: "traveler" } }));
  afterEach(() => localStorage.clear());
  const contentFetches = () => calls.filter((p) => p === "/content/content.json").length;
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  /** A page with the plan loaded at PUBLIC_V; `signal` is what /api/state reports after each poll. */
  async function open() {
    remember();
    const content = await load();
    const urls = await import("./content-urls");
    const view = renderHook(() => content.useContent());
    await waitFor(() => expect(view.result.current.data?.generatedAt).toBe(PUBLIC_V));
    return { ...content, view, signal: (v: string) => urls.notePlanPublished(v), reset: () => urls.resetContentResources() };
  }
  /** Signal again until the reload that was in flight has ended and a new one starts (a signal while one runs starts nothing). */
  const signalUntilFetch = async (signal: () => void, n: number) =>
    vi.waitFor(() => {
      signal();
      expect(contentFetches()).toBe(n);
    });

  it("the first reload of a version fails, the next signal for the same version reads it again and the new plan is adopted", async () => {
    const gate = deferred<void>();
    answers["/content/content.json"] = [json(bundle()), async () => {
        await gate.promise;
        throw new TypeError("Failed to fetch");
      }, json(bundle(LATER))];
    const p = await open();
    p.signal(LATER);
    await vi.waitFor(() => expect(contentFetches()).toBe(2));
    gate.resolve();
    await vi.waitFor(() => expect(p.view.result.current.error).toBeInstanceOf(Error));
    expect(p.view.result.current.data?.generatedAt, "the failed reload keeps the page's last good plan").toBe(PUBLIC_V);
    p.signal(LATER);
    await vi.waitFor(() => expect(p.view.result.current.data?.generatedAt).toBe(LATER));
    expect(contentFetches()).toBe(3);
    // Adopted: from now on the version is simply not newer than what the page has.
    p.signal(LATER);
    await Promise.resolve();
    expect(contentFetches()).toBe(3);
  });

  it("signals that arrive while a reload of that version runs start no second reload", async () => {
    const gate = deferred<void>();
    answers["/content/content.json"] = [json(bundle()), async () => (await gate.promise, json(bundle(LATER)))];
    const p = await open();
    p.signal(LATER);
    p.signal(LATER);
    await vi.waitFor(() => expect(contentFetches()).toBe(2));
    p.signal(LATER);
    expect(contentFetches()).toBe(2);
    gate.resolve();
    await vi.waitFor(() => expect(p.view.result.current.data?.generatedAt).toBe(LATER));
    expect(contentFetches()).toBe(2);
  });

  it("a cache that keeps answering with the old copy is asked a bounded number of times, then left alone", async () => {
    answers["/content/content.json"] = [json(bundle())]; // every answer is the old copy
    const p = await open();
    expect(p.PUBLISH_STALE_LIMIT).toBeGreaterThan(1);
    const limit = p.PUBLISH_STALE_LIMIT;
    p.signal(LATER);
    for (let n = 2; n <= 1 + limit; n++) await signalUntilFetch(() => p.signal(LATER), n);
    // The bound is reached: more signals fetch nothing more (a zero-delay yield lets any started reload show itself).
    for (let i = 0; i < 3; i++) {
      p.signal(LATER);
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(contentFetches()).toBe(1 + limit);
    // A newer publish is a new version with its own count.
    answers["/content/content.json"] = [json(bundle("2026-10-14T00:00:00.000Z"))];
    p.signal("2026-10-14T00:00:00.000Z");
    await vi.waitFor(() => expect(p.view.result.current.data?.generatedAt).toBe("2026-10-14T00:00:00.000Z"));
  });

  it("a failure is not an answer: any number of failed reloads still leaves the version retryable", async () => {
    answers["/content/content.json"] = [json(bundle()), new TypeError("down")];
    const p = await open();
    p.signal(LATER);
    for (let n = 2; n <= 6; n++) await signalUntilFetch(() => p.signal(LATER), n);
    answers["/content/content.json"] = [json(bundle(LATER))];
    await signalUntilFetch(() => p.signal(LATER), 7);
    await vi.waitFor(() => expect(p.view.result.current.data?.generatedAt).toBe(LATER));
  });

  it("another account signing in while the reload runs: its answer is not adopted, and it does not use up the version for the new account", async () => {
    const gate = deferred<void>();
    answers["/content/content.json"] = [json(bundle()), async () => (await gate.promise, json(bundle(LATER)))];
    const p = await open();
    p.signal(LATER);
    await vi.waitFor(() => expect(contentFetches()).toBe(2));
    // The account changes (sign-out, another account): memory is dropped while the old account's reload is still on its way.
    answers["/content/content.json"] = [json(bundle()), json(bundle(LATER))];
    p.reset();
    gate.resolve();
    await vi.waitFor(() => expect(contentFetches()).toBe(3));
    await vi.waitFor(() => expect(p.view.result.current.status).toBe("ready"));
    expect(p.view.result.current.data?.generatedAt, "the old account's answer was not adopted").toBe(PUBLIC_V);
    // The new account's plan is older than the publish: its first signal reads it, and that is adopted.
    await signalUntilFetch(() => p.signal(LATER), 4);
    await vi.waitFor(() => expect(p.view.result.current.data?.generatedAt).toBe(LATER));
  });
});
