import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, MAX_BATCH, MAX_BUFFER, pendingEvents, resetTracking, routePattern, setTrackingEnabled, track, trackView, viewDetail } from "./track";

describe("routePattern", () => {
  it("turns parameter values into their names", () => {
    expect(routePattern("/")).toBe("/");
    expect(routePattern("/map")).toBe("/map");
    expect(routePattern("/itinerary/2026-11-18", { date: "2026-11-18" })).toBe("/itinerary/:date");
    expect(routePattern("/destinations/lisbon", { city: "lisbon" })).toBe("/destinations/:city");
  });
  it("keeps only the first segment of a splat and never an odd address", () => {
    expect(routePattern("/prepare/apps", { "*": "prepare/apps" })).toBe("/prepare/*");
    expect(routePattern("/nope", { "*": "nope" })).toBe("/nope/*");
    expect(routePattern("/a b?c", {})).toBe("/*");
  });
});

describe("viewDetail", () => {
  it("keeps the tab value and only the NAME of the open parameter", () => {
    expect(viewDetail("?tab=map")).toBe("tab:map");
    expect(viewDetail("?open=h-1")).toBe("open");
    expect(viewDetail("?tab=map&open=h-1")).toBe("tab:map:open");
    expect(viewDetail("?tab=Not%20a%20slug!")).toBeUndefined();
    expect(viewDetail("?q=secret")).toBeUndefined();
  });
});

describe("track", () => {
  let sent: { url: string; body: any }[];
  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    resetTracking();
    setTrackingEnabled(true);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 201 });
    }));
  });
  afterEach(() => {
    setTrackingEnabled(false);
    resetTracking();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("does nothing unless enabled (as in the other tests)", () => {
    setTrackingEnabled(false);
    track("vote.set");
    expect(pendingEvents()).toHaveLength(0);
  });

  it("buffers, then sends one batch after the delay with the current path and one session id", async () => {
    trackView("/itinerary/:date", "tab:map");
    track("vote.set");
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/events");
    const [view, action] = sent[0].body.events;
    expect(view).toMatchObject({ kind: "view", name: "view", path: "/itinerary/:date", detail: "tab:map" });
    expect(action).toMatchObject({ kind: "action", name: "vote.set", path: "/itinerary/:date" });
    expect(view.session).toBe(action.session);
    expect(view).not.toHaveProperty("user");
    expect(pendingEvents()).toHaveLength(0);
  });

  it("drops names that are not slugs instead of sending them", () => {
    track("Vote Set");
    track("has space");
    expect(pendingEvents()).toHaveLength(0);
  });

  it("keeps events while offline, bounded to the newest", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    for (let i = 0; i < MAX_BUFFER + 25; i++) track("tap.x", { detail: `d${i}` });
    await flush();
    expect(sent).toHaveLength(0);
    expect(pendingEvents()).toHaveLength(MAX_BUFFER);
    expect(pendingEvents()[0].detail).toBe("d25");
  });

  it("puts a batch back when the network fails, and drops it on a refusal", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    track("a.b");
    await flush();
    expect(pendingEvents()).toHaveLength(1);
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 400 }));
    await flush();
    expect(pendingEvents()).toHaveLength(0);
  });

  it("sends at most a batch at a time and flushes with sendBeacon when hidden", async () => {
    for (let i = 0; i < MAX_BATCH + 5; i++) track("a.b");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[0].body.events).toHaveLength(MAX_BATCH);
    const beacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { onLine: true, sendBeacon: beacon });
    await flush(true);
    expect(beacon).toHaveBeenCalledOnce();
  });
});
