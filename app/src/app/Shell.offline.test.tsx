// @vitest-environment jsdom
/**
 * D.1 (S-F3, W-F1): the connection line shows as soon as the device goes offline, with no request made, and goes when it returns.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const m = vi.hoisted(() => ({ people: {} as PeopleData }));
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => m.people } satisfies PeopleMock));

const { OfflineBanner } = await import("./Shell");

const setOnLine = (v: boolean) => Object.defineProperty(window.navigator, "onLine", { value: v, configurable: true });

describe("the connection line follows the device", () => {
  afterEach(() => {
    setOnLine(true);
    vi.unstubAllGlobals();
  });

  it("appears when the device goes offline and goes when it returns, with no request", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    setOnLine(true);
    const refresh = vi.fn();
    m.people = { connection: "online", me: { id: "u-1" }, viewer: { id: "u-1" }, canWrite: true, parkedWrites: [], needsUpdateWrites: [], pendingWrites: 0, pendingExpenseIds: new Set<string>(), syncedAt: null, refresh };
    const { container } = render(<OfflineBanner />);
    expect(container.querySelector("[data-state]")).toBeNull();

    const start = Date.now();
    act(() => {
      setOnLine(false);
      window.dispatchEvent(new Event("offline"));
    });
    expect(Date.now() - start).toBeLessThan(1000);
    expect(container.querySelector('[data-state="offline"]')).not.toBeNull();
    expect(screen.getByText("Offline.")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();

    act(() => {
      setOnLine(true);
      window.dispatchEvent(new Event("online"));
    });
    expect(container.querySelector("[data-state]")).toBeNull();
  });
});
