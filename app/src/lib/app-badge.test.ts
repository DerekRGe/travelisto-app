// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAppBadge, installBadgeClear } from "./app-badge";

function fakeBadge(shown: { close: () => void }[] = []) {
  const clear = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: clear });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => ({ getNotifications: async () => shown }) } });
  return clear;
}
const setVisible = (v: "visible" | "hidden") => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });

afterEach(() => {
  Reflect.deleteProperty(navigator, "clearAppBadge");
  Reflect.deleteProperty(navigator, "serviceWorker");
  setVisible("visible");
});

describe("the number on the app icon", () => {
  it("is cleared, and the notifications on show are put away", async () => {
    const shown = [{ close: vi.fn() }, { close: vi.fn() }];
    const clear = fakeBadge(shown);
    await clearAppBadge();
    expect(clear).toHaveBeenCalledOnce();
    for (const n of shown) expect(n.close).toHaveBeenCalledOnce();
  });

  it("does nothing, quietly, where the browser has no badge or service worker", async () => {
    await expect(clearAppBadge()).resolves.toBeUndefined();
  });

  it("survives a browser that refuses", async () => {
    Object.defineProperty(navigator, "clearAppBadge", { configurable: true, value: () => Promise.reject(new Error("no")) });
    await expect(clearAppBadge()).resolves.toBeUndefined();
  });

  it("clears when the app comes on screen, not while it is hidden", async () => {
    const clear = fakeBadge();
    setVisible("hidden");
    installBadgeClear();
    expect(clear).not.toHaveBeenCalled();
    setVisible("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
  });
});
