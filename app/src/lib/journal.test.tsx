// @vitest-environment jsdom
/** F01: a waiting post belongs to the account that wrote it, whatever happens to that account while it waits. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeIdb, idbRows, installFakeIdb } from "@/test/fake-idb";
import { discardComposition, forgetJournal, journalGeneration, journalSession, loadComposition, type QueuedPost, saveComposition, setJournalGeneration, unsentJournalCount, useJournal, useJournalSender } from "./journal";

const A = "Alex@Example.com";
const B = "casey@example.com";
const draft = (body: string) => ({ trip_date: "2026-11-08", kind: null, item: null, body, travelers_only: false });
const rows = () => idbRows<QueuedPost>("fx27-journal", "posts");
const photo = () => new File(["jpeg"], "a.jpg", { type: "image/jpeg" });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const ok = (body: unknown = { posts: [] }, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

/** What reached the server, and optionally hold the answer to the next sends. */
let calls: { url: string; init?: RequestInit }[];
let hold: ((url: string, init?: RequestInit) => Promise<Response> | undefined) | undefined;
const sends = () => calls.filter((c) => c.init?.method === "POST" || c.init?.method === "PUT");

let gen = 100;
/** The account changing, as people-session.ts reports it. */
const nextAccount = () => {
  gen = journalGeneration() + 1;
  setJournalGeneration(gen);
  return gen;
};
const asTraveler = (owner: string, over: Partial<Parameters<typeof useJournal>[0]> = {}) => renderHook((p: Parameters<typeof useJournal>[0]) => useJournal(p), { initialProps: { owner, role: "traveler", generation: gen, canPost: true, confirmed: true, ...over } });

beforeEach(() => {
  installFakeIdb();
  localStorage.clear();
  calls = [];
  hold = undefined;
  gen = nextAccount();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return hold?.(url, init) ?? Promise.resolve(init?.method === "POST" || init?.method === "PUT" ? ok({ ok: true }) : ok());
    }),
  );
});

const queueOffline = async (owner: string, body = "from the train") => {
  const h = asTraveler(owner, { confirmed: false });
  await settle();
  await act(() => h.result.current.add(draft(body), [photo()]));
  await settle();
  h.unmount();
};

describe("an account's waiting posts", () => {
  it("stay out of reach of another account: not visible, not deletable, not sent", async () => {
    await queueOffline(A);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].owner).toBe("alex@example.com");
    const id = rows()[0].id;

    gen = nextAccount();
    const casey = asTraveler(B);
    await settle();
    expect(casey.result.current.waiting).toEqual([]);
    expect(sends()).toEqual([]);
    await act(() => casey.result.current.discard(id));
    await settle();
    expect(rows()).toHaveLength(1);
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(sends()).toEqual([]);
    casey.unmount();

    // Alex comes back: still there, and his to send.
    gen = nextAccount();
    const alex = asTraveler(A);
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(sends().map((c) => c.init?.method)).toEqual(["POST", "PUT"]);
    expect(JSON.parse(String(sends()[0].init?.body))).not.toHaveProperty("owner");
    alex.unmount();
  });

  it("are deleted on sign-out, so the next person can never get them", async () => {
    await queueOffline(A);
    gen = nextAccount();
    await forgetJournal(A);
    expect(rows()).toEqual([]);
    const casey = asTraveler(B);
    await settle();
    expect(sends()).toEqual([]);
    expect(casey.result.current.waiting).toEqual([]);
  });

  it("sends nothing after a role downgrade", async () => {
    await queueOffline(A);
    gen = nextAccount();
    const family = renderHook(() => useJournal({ owner: A, role: "family", generation: gen, canPost: true, confirmed: true }));
    await settle();
    expect(sends()).toEqual([]);
    expect(family.result.current.waiting).toEqual([]);
    expect(family.result.current.canCompose).toBe(false);
  });

  it("stops at once when the account changes during an upload", async () => {
    await queueOffline(A);
    const post = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? post.promise : undefined);
    const alex = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    const signal = sends()[0].init?.signal as AbortSignal;

    nextAccount();
    expect(signal.aborted).toBe(true);
    post.resolve(ok({ ok: true }));
    await settle();
    // No photo upload under the new account, and the old post is left as it was.
    expect(sends()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
    alex.unmount();
  });

  it("ignores a late refusal from an old generation", async () => {
    await queueOffline(A);
    const post = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? post.promise : undefined);
    const alex = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    nextAccount();
    post.resolve(ok({ error: "no" }, 422));
    await settle();
    expect(rows()[0].refused).toBeUndefined();
    alex.unmount();
  });

  it("cannot come back from background work after a clean-up", async () => {
    const bitmap = deferred<never>();
    vi.stubGlobal("createImageBitmap", () => bitmap.promise.then(() => Promise.reject(new Error("can't draw"))));
    const h = asTraveler(A, { confirmed: false });
    await settle();
    const adding = h.result.current.add(draft("slow photo"), [photo()]).catch((e: Error) => e.constructor.name);
    await settle();
    await forgetJournal(A);
    bitmap.resolve(undefined as never);
    await expect(adding).resolves.toBeDefined();
    await settle();
    expect(rows()).toEqual([]);

    // A send already answered when the clean-up lands writes nothing either.
    await queueOffline(A, "second");
    const post = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? post.promise : undefined);
    const again = asTraveler(A);
    await waitFor(() => expect(sends().length).toBeGreaterThan(0));
    await forgetJournal(A);
    post.resolve(ok({ error: "no" }, 422));
    await settle();
    expect(rows()).toEqual([]);
    again.unmount();
  });
});

describe("the server says another account is signed in", () => {
  const mismatch = () => ok({ error: "x", code: "journal_owner_mismatch" }, 409);

  it("stops: the post stays, nothing more is sent, and the identity is asked for", async () => {
    await queueOffline(A, "first");
    await queueOffline(A, "second");
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(mismatch()) : undefined);
    const onOwnerMismatch = vi.fn();
    const h = asTraveler(A, { onOwnerMismatch });
    await waitFor(() => expect(onOwnerMismatch).toHaveBeenCalledTimes(1));
    await settle();
    expect(sends()).toHaveLength(1);
    expect(new Headers(sends()[0].init?.headers).get("x-journal-owner")).toBe("alex@example.com");
    expect(rows()).toHaveLength(2);
    expect(rows().every((r) => !r.refused)).toBe(true);
    h.unmount();
  });

  it("an ordinary 409 is still a refusal, and the photo upload carries the owner", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "PUT" ? Promise.resolve(ok({ error: "too many" }, 409)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(rows()[0].refused).toBe("too many"));
    expect(new Headers(sends()[1].init?.headers).get("x-journal-owner")).toBe("alex@example.com");
    h.unmount();
  });
});

describe("posts from before accounts", () => {
  const seedV1 = () =>
    new Promise<void>((done) => {
      const r = fakeIdb.open("fx27-journal", 1) as unknown as { result: { createObjectStore(n: string, o: object): void; transaction(): { objectStore(n: string): { put(v: object): void }; oncomplete: () => void } }; onupgradeneeded: () => void; onsuccess: () => void };
      r.onupgradeneeded = () => r.result.createObjectStore("posts", { keyPath: "id" });
      r.onsuccess = () => {
        const t = r.result.transaction();
        t.objectStore("posts").put({ id: "post-old", ...draft("whose was this?"), photos: [] });
        t.oncomplete = () => done();
      };
    });

  it("are quarantined: never shown, never sent, removed on sign-out", async () => {
    await seedV1();
    const h = asTraveler(A);
    await settle();
    expect(rows()[0].quarantined).toBe(true);
    expect(h.result.current.waiting).toEqual([]);
    expect(sends()).toEqual([]);
    expect(await unsentJournalCount(A)).toBe(0);
    await forgetJournal(A);
    expect(rows()).toEqual([]);
  });
});

describe("who may write and send", () => {
  it("an established traveler can write offline; it is sent once the account is confirmed", async () => {
    const h = asTraveler(A, { confirmed: false });
    await settle();
    expect(h.result.current.canCompose).toBe(true);
    await act(() => h.result.current.add(draft("no signal here"), [photo()]));
    await settle();
    expect(h.result.current.waiting).toHaveLength(1);
    expect(sends()).toEqual([]);
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(sends().map((c) => c.init?.method)).toEqual(["POST", "PUT"]);
  });

  it("a remembered but unconfirmed identity never starts a send, online event or not", async () => {
    await queueOffline(A);
    const h = asTraveler(A, { confirmed: false });
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(sends()).toEqual([]);
    expect(h.result.current.waiting).toHaveLength(1);
  });

  it("a read-only preview starts no sends and cannot write", async () => {
    await queueOffline(A);
    localStorage.setItem("fx27:view-as-family", "1");
    const h = asTraveler(A);
    await settle();
    expect(sends()).toEqual([]);
    expect(h.result.current.canCompose).toBe(false);
    await expect(h.result.current.add(draft("x"), [])).rejects.toThrow("journal-unavailable");
  });

  it("nobody signed in cannot write", async () => {
    const h = renderHook(() => useJournal({ owner: null, generation: gen, canPost: true, confirmed: true }));
    await settle();
    await expect(h.result.current.add(draft("x"), [])).rejects.toThrow("journal-unavailable");
  });

  it("a stale render's session does nothing", () => {
    expect(journalSession({ owner: A, role: "traveler", generation: gen - 1 })).toBeNull();
  });
});

describe("unfinished compositions (the storage for F23)", () => {
  const session = (owner: string) => journalSession({ owner, role: "traveler", generation: gen })!;

  it("come back for the same account only, and go on discard or sign-out", async () => {
    await saveComposition(session(A), draft("half a thought"), [{ id: "p1", blob: photo(), name: "a.jpg" }]);
    expect((await loadComposition(session(A)))?.draft.body).toBe("half a thought");
    expect(await loadComposition(session(B))).toBeNull();
    await discardComposition(session(A));
    expect(await loadComposition(session(A))).toBeNull();
    await saveComposition(session(A), draft("again"), []);
    await forgetJournal(A);
    expect(await loadComposition(session(A))).toBeNull();
  });

  it("a save still on its way when the account changes writes nothing", async () => {
    const s = session(A);
    nextAccount();
    await expect(saveComposition(s, draft("late"), [])).rejects.toBeDefined();
    expect(idbRows("fx27-journal", "compositions")).toEqual([]);
  });

  it("are removed by a successful post", async () => {
    await saveComposition(session(A), draft("draft"), []);
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add(draft("posted"), []));
    expect(await loadComposition(session(A))).toBeNull();
  });
});

describe("delivery on a bad connection (F10)", () => {
  const session = (owner: string) => journalSession({ owner, role: "traveler", generation: gen })!;
  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const puts = () => sends().filter((c) => c.init?.method === "PUT");
  const posts = () => sends().filter((c) => c.init?.method === "POST");
  const feedCalls = () => calls.filter((c) => !c.init?.method || c.init.method === "GET");
  const server = (id: string, body = "x") => ({ id, author: "E", trip_date: "2026-11-08", kind: null, item: null, body, travelers_only: false, created_at: "2026-11-08T01:00:00Z", mine: false, photos: [] });
  const three = () => [photo(), photo(), photo()];

  afterEach(() => vi.useRealTimers());

  it("a request that hangs ends, doesn't hold the flush, and is retried on a timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await queueOffline(A);
    let hang = true;
    hold = (_u, init) => (init?.method === "POST" && hang ? new Promise<Response>(() => {}) : undefined);
    const h = asTraveler(A);
    await tick(100);
    expect(sends()).toHaveLength(1);
    expect(h.result.current.delivery.state).toBe("sending");
    hang = false;
    await tick(15_100);
    expect(h.result.current.delivery.state).toBe("unreachable");
    await tick(20_000);
    await waitFor(() => expect(rows()).toHaveLength(0));
    h.unmount();
  });

  it("posting never waits for a stalled send", async () => {
    await queueOffline(A, "first");
    hold = (_u, init) => (init?.method === "POST" ? new Promise<Response>(() => {}) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    let done = false;
    await act(async () => {
      await h.result.current.add(draft("second"), []);
      done = true;
    });
    expect(done).toBe(true);
    expect(rows()).toHaveLength(2);
    h.unmount();
  });

  it("a second post added during a flush goes out in that flush", async () => {
    await queueOffline(A, "first");
    const first = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? first.promise : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    hold = undefined;
    await act(() => h.result.current.add(draft("second"), []));
    first.resolve(ok({ ok: true }));
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(posts().map((c) => JSON.parse(String(c.init?.body)).body)).toEqual(["first", "second"]);
    h.unmount();
  });

  it("an expired sign-in keeps the post for its owner and says so", async () => {
    await queueOffline(A);
    const expired = Object.assign(new Response(null, { status: 200 }), {});
    Object.defineProperty(expired, "type", { value: "opaqueredirect" });
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(expired) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(h.result.current.delivery.state).toBe("signin"));
    expect(rows()[0].owner).toBe("alex@example.com");
    expect(rows()[0].refused).toBeUndefined();
    h.unmount();
  });

  it("a rate limit waits as long as the server asked, even if the app comes back to the front", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await queueOffline(A);
    let limited = true;
    hold = (_u, init) => (init?.method === "POST" && limited ? Promise.resolve(new Response(JSON.stringify({ error: "slow" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "120" } })) : undefined);
    const h = asTraveler(A);
    await tick(100);
    expect(h.result.current.delivery.state).toBe("busy");
    expect(h.result.current.delivery.retry_at).toBeGreaterThan(Date.now() + 100_000);
    expect(posts()).toHaveLength(1);
    limited = false;
    window.dispatchEvent(new Event("focus"));
    await tick(100);
    expect(posts()).toHaveLength(1);
    await tick(121_000);
    await waitFor(() => expect(rows()).toHaveLength(0));
    h.unmount();
  });

  it("a server fault keeps retrying without reopening the app", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await queueOffline(A);
    let down = 2;
    hold = (_u, init) => (init?.method === "POST" && down-- > 0 ? Promise.resolve(ok({ error: "boom" }, 503)) : undefined);
    const h = asTraveler(A);
    await tick(100);
    expect(h.result.current.delivery.state).toBe("server");
    await tick(16_000);
    await tick(31_000);
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(posts().length).toBeGreaterThanOrEqual(3);
    h.unmount();
  });

  it("a 200 that isn't the worker's JSON isn't counted as sent", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(new Response("<html>challenge</html>", { status: 200, headers: { "content-type": "text/html" } })) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(h.result.current.delivery.state).toBe("unreachable"));
    expect(rows()[0].published).toBeUndefined();
    h.unmount();
  });

  it("a preview refusal stops, doesn't pile up, and closes the composer", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(ok({ error: "preview", code: "preview_read_only" }, 403)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(h.result.current.delivery.state).toBe("preview"));
    expect(h.result.current.canCompose).toBe(false);
    expect(rows()[0].refused).toBeUndefined();
    h.unmount();
  });

  it("a refused post can be retried", async () => {
    await queueOffline(A);
    let refuse = true;
    hold = (_u, init) => (init?.method === "POST" && refuse ? Promise.resolve(ok({ error: "bad" }, 400)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(rows()[0].refused_status).toBe(400));
    refuse = false;
    await act(() => h.result.current.retry(rows()[0].id));
    await waitFor(() => expect(rows()).toHaveLength(0));
    h.unmount();
  });

  it("a refused post can go back to the composer, photos included, and leaves the queue", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(ok({ error: "bad" }, 400)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(rows()[0]?.refused).toBeDefined());
    await act(async () => expect(await h.result.current.editRefused(rows()[0].id)).toBe(true));
    expect(rows()).toEqual([]);
    const back = await loadComposition(session(A));
    expect(back?.draft.body).toBe("from the train");
    expect(back?.photos).toHaveLength(1);
    h.unmount();
  });

  it("partial photo failure: the text is online, good photos land, the refused one is reported and doesn't re-post", async () => {
    let n = 0;
    hold = (_u, init) => (init?.method === "PUT" && n++ === 1 ? Promise.resolve(ok({ error: "too large" }, 413)) : undefined);
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add(draft("three photos"), three()));
    await settle();
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(rows()[0]?.refused_status).toBe(413));
    expect(puts()).toHaveLength(3);
    expect(posts()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ published: true, sent_photos: 2 });
    expect(rows()[0].photos).toHaveLength(1);
    expect(await h.result.current.editRefused(rows()[0].id)).toBe(false);

    await act(() => h.result.current.retry(rows()[0].id));
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(posts()).toHaveLength(1); // the text isn't sent twice
    h.unmount();
  });

  it("a connection lost mid-photos resumes where it stopped", async () => {
    let n = 0;
    let down = true;
    hold = (_u, init) => (init?.method === "PUT" && down && n++ === 1 ? Promise.reject(new TypeError("failed")) : undefined);
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add(draft("x"), three()));
    await settle();
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(h.result.current.delivery.state).toBe("unreachable"));
    expect(rows()[0].photos).toHaveLength(2);
    down = false;
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(posts()).toHaveLength(1);
    expect(puts()).toHaveLength(4); // 1, the failed 2, then 2 and 3
    h.unmount();
  });

  it("discarding a published post's unsent photos sends no delete", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "PUT" ? Promise.resolve(ok({ error: "bad type" }, 415)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(rows()[0]?.published).toBe(true));
    await waitFor(() => expect(rows()[0]?.refused_status).toBe(415));
    await act(() => h.result.current.discard(rows()[0].id));
    expect(rows()).toEqual([]);
    expect(calls.filter((c) => c.init?.method === "DELETE")).toEqual([]);
    h.unmount();
  });

  it("a post discarded while another is sending is never sent", async () => {
    await queueOffline(A, "first");
    await queueOffline(A, "second");
    const first = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? first.promise : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    hold = undefined;
    const second = rows().find((r) => r.body === "second")!;
    await act(() => h.result.current.discard(second.id));
    first.resolve(ok({ ok: true }));
    await waitFor(() => expect(rows()).toHaveLength(0));
    await settle();
    expect(posts().map((c) => JSON.parse(String(c.init?.body)).body)).toEqual(["first"]);
    h.unmount();
  });

  it("leaving out the photos stops the ones not yet sent", async () => {
    const put = deferred<Response>();
    hold = (_u, init) => (init?.method === "PUT" ? put.promise : undefined);
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add(draft("x"), three()));
    await settle();
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(puts()).toHaveLength(1));
    await act(() => h.result.current.discard(rows()[0].id));
    hold = undefined;
    put.resolve(ok({ ok: true }));
    await settle();
    expect(puts()).toHaveLength(1);
    expect(rows()).toEqual([]);
    h.unmount();
  });

  it("a refused post isn't sent again until someone asks", async () => {
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(ok({ error: "bad" }, 400)) : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(rows()[0]?.refused).toBeDefined());
    hold = undefined;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(posts()).toHaveLength(1);
    h.unmount();
  });

  it("a photo gets longer on each failed try, so a slow line can finish", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = asTraveler(A, { confirmed: false });
    await tick(50);
    await act(() => h.result.current.add(draft("x"), [photo()]));
    await tick(50);
    hold = (_u, init) => (init?.method === "PUT" ? new Promise<Response>(() => {}) : undefined);
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await tick(20_000);
    expect(h.result.current.delivery.state).toBe("sending"); // not the 15s of an ordinary request
    await tick(26_000);
    expect(h.result.current.delivery.state).toBe("unreachable");
    expect(puts()).toHaveLength(1);
    await tick(15_100); // the timed retry
    expect(puts()).toHaveLength(2);
    await tick(60_000);
    expect(h.result.current.delivery.state).toBe("sending"); // twice as long as the first try
    await tick(31_000);
    expect(h.result.current.delivery.state).toBe("unreachable");
    h.unmount();
  });

  it("a timer that has fired can be set again, and retries keep coming", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await queueOffline(A);
    hold = (_u, init) => (init?.method === "POST" ? Promise.resolve(ok({ error: "boom" }, 503)) : undefined);
    const h = asTraveler(A);
    await tick(100);
    for (const wait of [15_100, 30_100, 60_100]) await tick(wait);
    expect(posts().length).toBeGreaterThanOrEqual(4);
    expect(h.result.current.delivery.retry_at).not.toBeNull();
    h.unmount();
  });

  it("storage failing mid-flush says so and tries again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await queueOffline(A);
    const real = globalThis.indexedDB;
    const failing = () => {
      const r: { error: Error; onerror?: () => void } = { error: new Error("no") };
      setTimeout(() => r.onerror?.(), 0);
      return r;
    };
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: { open: failing } });
    const h = asTraveler(A);
    await tick(100);
    expect(h.result.current.delivery.state).toBe("storage");
    expect(h.result.current.delivery.retry_at).not.toBeNull();
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, writable: true, value: real });
    await tick(15_200);
    await waitFor(() => expect(rows()).toHaveLength(0));
    h.unmount();
  });

  it("a caption with a broken emoji still goes out, without the broken half", async () => {
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add(draft("x"), [{ id: "p", blob: photo(), name: "a.jpg", caption: "ok \uD83D" }]));
    await settle();
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(new Headers(puts()[0].init?.headers).get("x-journal-caption")).toBe(encodeURIComponent("ok "));
    h.unmount();
  });

  it("a post saved with a Blob by an older version still sends its photo", async () => {
    const blob = new Blob(["legacy"], { type: "image/png" });
    await new Promise<void>((done) => {
      const r = indexedDB.open("fx27-journal", 2);
      r.onsuccess = () => {
        const tx2 = r.result.transaction("posts", "readwrite");
        tx2.objectStore("posts").put({ id: "post-legacy01", owner: "alex@example.com", ...draft("old"), photos: [{ id: "photo-legacy1", blob }] });
        tx2.oncomplete = () => done();
      };
      r.onupgradeneeded = () => {
        r.result.createObjectStore("posts", { keyPath: "id" });
        r.result.createObjectStore("compositions", { keyPath: "owner" });
      };
    });
    const h = asTraveler(A);
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect((puts()[0].init?.body as Blob).size).toBe(blob.size);
    expect((puts()[0].init?.body as Blob).type).toBe("image/png");
    h.unmount();
  });

  it("a post discarded during a send isn't brought back by that send", async () => {
    await queueOffline(A);
    const post = deferred<Response>();
    hold = (_u, init) => (init?.method === "POST" ? post.promise : undefined);
    const h = asTraveler(A);
    await waitFor(() => expect(sends()).toHaveLength(1));
    await act(() => h.result.current.discard(rows()[0].id));
    post.resolve(ok({ ok: true }));
    await settle();
    expect(rows()).toEqual([]);
    h.unmount();
  });

  describe("the shared feed", () => {
    const feedHolds = (posts: unknown[]) => {
      hold = (_u, init) => (!init?.method || init.method === "GET" ? Promise.resolve(ok({ posts })) : undefined);
    };

    it("screens share one copy, and another traveler's post appears on focus without navigating", async () => {
      feedHolds([server("post-a")]);
      const a = asTraveler(A);
      const b = renderHook(() => useJournal());
      await waitFor(() => expect(a.result.current.posts).toHaveLength(1));
      expect(b.result.current.posts).toHaveLength(1);
      feedHolds([server("post-b"), server("post-a")]);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(b.result.current.posts).toHaveLength(2));
      expect(a.result.current.posts).toHaveLength(2);
      a.unmount();
      b.unmount();
    });

    it("refreshes on an interval while visible, and not while hidden", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      feedHolds([server("post-a")]);
      const a = asTraveler(A);
      await tick(100);
      const before = feedCalls().length;
      await tick(61_000);
      expect(feedCalls().length).toBeGreaterThan(before);
      const during = feedCalls().length;
      const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await tick(61_000);
      expect(feedCalls().length).toBe(during);
      hidden.mockRestore();
      a.unmount();
    });

    it("keeps what's on screen when a refresh fails, and drops it when the account changes", async () => {
      feedHolds([server("post-a")]);
      const a = asTraveler(A);
      await waitFor(() => expect(a.result.current.posts).toHaveLength(1));
      hold = () => Promise.reject(new TypeError("offline"));
      await act(() => a.result.current.reload(true));
      expect(a.result.current.posts).toHaveLength(1);
      expect(a.result.current.failed).toBe(true);
      hold = () => new Promise<Response>(() => {});
      act(() => void setJournalGeneration(journalGeneration() + 1));
      await act(async () => {});
      expect(a.result.current.posts).toBeUndefined();
      a.unmount();
    });

    it("a late feed from the old account never lands", async () => {
      const late = deferred<Response>();
      hold = () => late.promise;
      const a = asTraveler(A);
      await waitFor(() => expect(calls.length).toBeGreaterThan(0));
      act(() => void setJournalGeneration(journalGeneration() + 1));
      hold = () => new Promise<Response>(() => {});
      late.resolve(ok({ posts: [server("post-old")] }));
      await settle();
      expect(a.result.current.posts).toBeUndefined();
      a.unmount();
    });
  });

  it("the sign-out count includes an unfinished draft", async () => {
    await saveComposition(session(A), draft("half"), []);
    expect(await unsentJournalCount(A)).toBe(1);
    await queueOffline(A);
    expect(await unsentJournalCount(A)).toBe(1); // posting took the draft's place in one step
  });
});

describe("the app-wide sender", () => {
  const sender = (over: Partial<Parameters<typeof useJournalSender>[0]> = {}) => renderHook(() => useJournalSender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true, ...over }));

  it("delivers from any screen, without the feed", async () => {
    await queueOffline(A);
    calls = [];
    const h = sender();
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(calls.every((c) => c.init?.method === "POST" || c.init?.method === "PUT")).toBe(true);
    h.unmount();
  });

  it("family, a preview and View as family start nothing", async () => {
    await queueOffline(A);
    calls = [];
    const family = sender({ role: "family" });
    const preview = sender({ canPost: false });
    localStorage.setItem("fx27:view-as-family", "1");
    const viewAs = sender();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(sends()).toEqual([]);
    expect(rows()).toHaveLength(1);
    [family, preview, viewAs].forEach((h) => h.unmount());
  });

  it("waits for the account to be confirmed", async () => {
    await queueOffline(A);
    calls = [];
    const h = sender({ confirmed: false });
    await settle();
    expect(sends()).toEqual([]);
    h.unmount();
  });
});

describe("storage that won't answer", () => {
  it("sign-out doesn't wait forever for a hung IndexedDB", async () => {
    const { clearPrivateSession } = await import("./people-session");
    Object.defineProperty(globalThis, "indexedDB", { value: { open: () => ({}) }, configurable: true, writable: true });
    vi.useFakeTimers();
    try {
      const done = clearPrivateSession(A);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(done).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a blocked upgrade is an error, not a wait", async () => {
    const pending: { onblocked?: () => void }[] = [];
    Object.defineProperty(globalThis, "indexedDB", { value: { open: () => (pending.push({}), pending[pending.length - 1]) }, configurable: true, writable: true });
    const forgetting = forgetJournal(A);
    await vi.waitFor(() => expect(pending[0]?.onblocked).toBeDefined());
    pending[0].onblocked?.();
    await expect(forgetting).rejects.toThrow("journal-storage-blocked");
  });
});

describe("sign-out integration", () => {
  it("clearPrivateSession removes the account's waiting posts", async () => {
    const { clearPrivateSession } = await import("./people-session");
    await queueOffline(A);
    gen = nextAccount();
    await clearPrivateSession(A);
    expect(rows()).toEqual([]);
  });
});

describe("photos first (post-trip B4)", () => {
  const sent = (method: string) => calls.filter((c) => c.init?.method === method);
  it("a photos-only post goes through the queue: the empty text, then the photo", async () => {
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.add({ ...draft(""), lang: "es-MX" }, [photo()]));
    await settle();
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(rows()).toHaveLength(0));
    const [post] = sent("POST");
    expect(JSON.parse(String(post.init?.body))).toMatchObject({ body: "", lang: "es-MX" });
    expect(sent("PUT")).toHaveLength(1);
    expect(sent("PUT")[0].url).toContain(`/api/journal/${JSON.parse(String(post.init?.body)).id}/photos/`);
    h.unmount();
  });

  it("photos for someone else's post wait and send to that post, never as a new post", async () => {
    const h = asTraveler(A, { confirmed: false });
    await settle();
    await act(() => h.result.current.addPhotosTo({ id: "post-blair-1", author: "Blair", trip_date: "2026-11-09", travelers_only: false }, [photo(), photo()]));
    await settle();
    expect(rows()[0]).toMatchObject({ target: "post-blair-1", target_author: "Blair", published: true });
    h.rerender({ owner: A, role: "traveler", generation: gen, canPost: true, confirmed: true });
    await waitFor(() => expect(rows()).toHaveLength(0));
    expect(sent("POST")).toHaveLength(0);
    expect(sent("PUT").map((c) => c.url.split("/photos/")[0])).toEqual(["/api/journal/post-blair-1", "/api/journal/post-blair-1"]);
    h.unmount();
  });
});
