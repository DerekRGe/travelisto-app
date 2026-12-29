// @vitest-environment jsdom
/** R3: signing out, or another account on the phone, stops this device getting the previous person's pushes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPushOwner, forgetDevicePush, pushOwnerKey } from "./notify";

let sub: { endpoint: string; unsubscribe: ReturnType<typeof vi.fn> } | null;
let fetches: { url: string; method: string; body: string }[];

beforeEach(() => {
  sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", unsubscribe: vi.fn(async () => true) };
  fetches = [];
  Object.assign(window, { PushManager: function PushManager() {}, Notification: { permission: "granted" } });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) },
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    fetches.push({ url: String(url), method: String(init?.method), body: String(init?.body) });
    return Response.json({ ok: true });
  });
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("forgetDevicePush", () => {
  it("tells the worker and the browser, and forgets whose it was", async () => {
    localStorage.setItem(pushOwnerKey(), "blair@example.com");
    await forgetDevicePush();
    expect(sub!.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fetches).toEqual([{ url: "/api/notify/subscription", method: "DELETE", body: JSON.stringify({ endpoint: sub!.endpoint }) }]);
    expect(localStorage.getItem(pushOwnerKey())).toBeNull();
  });

  it("offline, the browser still unsubscribes and sign-out isn't held up", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise(() => {})); // never answers
    const t0 = Date.now();
    await forgetDevicePush(200);
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(sub!.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("never throws", async () => {
    sub!.unsubscribe.mockRejectedValue(new Error("boom"));
    await expect(forgetDevicePush()).resolves.toBeUndefined();
  });
});

describe("checkPushOwner", () => {
  it("drops a subscription made for someone else, keeps one made for this account", async () => {
    localStorage.setItem(pushOwnerKey(), "blair@example.com");
    await checkPushOwner("BLAIR@example.com");
    expect(sub!.unsubscribe).not.toHaveBeenCalled();
    await checkPushOwner("casey@example.com");
    expect(sub!.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
