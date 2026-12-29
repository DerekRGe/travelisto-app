import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANGED_MEANWHILE } from "@/shared/api";
import { ApiError, api, friendlyError, request } from "./people-api";

afterEach(() => vi.unstubAllGlobals());

describe("api timeout", () => {
  it("sends a timeout signal, and a timed-out request becomes the offline-friendly ApiError", async () => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.reject(new DOMException("timed out", "TimeoutError")));
    vi.stubGlobal("fetch", fetchMock);
    const err = await api("POST", "/api/x", {}).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(0);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("treats a body that never finishes as the same failure", async () => {
    const res = { type: "basic", status: 200, ok: true, headers: new Headers({ "content-type": "application/json" }), json: () => Promise.reject(new DOMException("timed out", "TimeoutError")) };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(res)));
    await expect(api("GET", "/api/x")).rejects.toMatchObject({ status: 0 });
  });
});

describe("request", () => {
  it("sends a photo as is, with the caller's headers", async () => {
    const fetchMock = vi.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ id: "p" }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const blob = new Blob(["x"], { type: "image/jpeg" });
    await request("PUT", "/api/x", { raw: blob, headers: { "content-type": "image/jpeg" } });
    expect(fetchMock.mock.calls[0][1].body).toBe(blob);
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("content-type")).toBe("image/jpeg");
  });

  it("ends a request that never answers, whether or not the network honours the abort", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", () => new Promise(() => {}));
      const done = request("GET", "/api/x", { timeoutMs: 1000 }).catch((e: ApiError) => e.status);
      await vi.advanceTimersByTimeAsync(1001);
      await expect(done).resolves.toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends when the headers arrive but the body never does", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, type: "basic", headers: new Headers({ "content-type": "application/json" }), json: () => new Promise(() => {}) }));
      const done = request("GET", "/api/x", { timeoutMs: 1000 }).catch((e: ApiError) => e.status);
      await vi.advanceTimersByTimeAsync(1001);
      await expect(done).resolves.toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops when the caller stops it", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const ac = new AbortController();
    const done = request("GET", "/api/x", { signal: ac.signal }).catch((e: ApiError) => e.status);
    ac.abort();
    await expect(done).resolves.toBe(0);
  });
});

describe("friendlyError", () => {
  it("says a write lost to a change made meanwhile was not saved and the page reloads, not that it was too late to delete", () => {
    expect(friendlyError(new ApiError("This task changed meanwhile", 409, false, undefined, CHANGED_MEANWHILE, true))).toBe("Couldn't save — someone changed it meanwhile. The page will refresh.");
  });
});
