// @vitest-environment jsdom
/**
 * H.3 review fix (A4): the travelers' private plan waits for /api/me to confirm the account, not for the whole sync.
 * The real PeopleProvider and content hooks, with fetch answered per path: /api/me confirming is enough, whatever
 * /api/state does (still loading, or 429); an offline start uses the last copy; nothing private is asked for first.
 */
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, PeopleState } from "@/shared/api";

const blair: Me = { name: "Blair", email: "blair@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const PUBLIC_V = "2026-10-12T00:00:00.000Z";
const bundle = { generatedAt: PUBLIC_V, commit: "abc", trip: { start: "2026-11-08", end: "2026-11-21", travelers: [], overviewHtml: "" }, destinations: [], hotels: [], restaurants: [], shopping: [], experiences: [], transport: [], places: [], images: {}, days: [], changesets: [], budget: { rows: [], summaryHtml: "" }, pages: [] };
const privatePlan = { generatedAt: PUBLIC_V, budget: { rows: [{ id: "b1", category: "hotel", est_local: 1000 }], summaryHtml: "" }, pages: [], fields: {} };
const state = (): PeopleState => ({ me: blair, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [] });

type Route = () => Response | Promise<Response>;
let calls: string[];
function serve(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const path = new URL(String(input instanceof Request ? input.url : input), window.location.origin).pathname;
      calls.push(path);
      const r = routes[path];
      return r ? r() : json({ error: "not found" }, 404);
    }),
  );
}
const never = () => new Promise<Response>(() => {});

let priv: { status: string; data: unknown };
async function mount() {
  // Both from the same fresh module graph, so the hook sees this provider.
  const { usePrivatePlan } = await import("./content");
  const { PeopleProvider } = await import("./people");
  function Probe() {
    priv = usePrivatePlan();
    return null;
  }
  return render(
    <PeopleProvider>
      <Probe />
    </PeopleProvider>,
  );
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me: blair, at: "2026-01-01T00:00:00Z" }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("A4: the private plan follows /api/me, not the whole sync", () => {
  it("is asked for once /api/me confirms, while /api/state is still loading", async () => {
    let meAnswered = false;
    serve({
      "/api/me": () => {
        meAnswered = true;
        return json(blair);
      },
      "/api/state": never,
      "/content/content.json": () => json(bundle),
      "/api/plan/private": () => {
        // Never before the account is confirmed.
        expect(meAnswered).toBe(true);
        return json(privatePlan);
      },
    });
    await mount();
    await waitFor(() => expect(priv.status).toBe("ready"), { timeout: 3000 });
    expect(calls).toContain("/api/plan/private");
  });

  it("is still asked for when /api/state answers 429 after /api/me confirmed", async () => {
    // A synced copy on this phone: a 429 then keeps what is shown and waits (rateLimitedRefresh), leaving the sync "loading".
    localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(blair.email)}`, JSON.stringify({ state: state(), at: "2026-01-01T00:00:00Z" }));
    serve({
      "/api/me": () => json(blair),
      "/api/state": () => json({ error: "slow down" }, 429, { "retry-after": "60" }),
      "/content/content.json": () => json(bundle),
      "/api/plan/private": () => json(privatePlan),
    });
    await mount();
    await waitFor(() => expect(priv.status).toBe("ready"), { timeout: 3000 });
  });

  it("an offline start uses the last copy (the service worker's answer)", async () => {
    serve({
      "/api/me": () => Promise.reject(new TypeError("Failed to fetch")),
      "/api/state": () => Promise.reject(new TypeError("Failed to fetch")),
      "/content/content.json": () => json(bundle),
      "/api/plan/private": () => json(privatePlan), // what the service worker's cache would answer offline
    });
    await mount();
    await waitFor(() => expect(priv.status).toBe("ready"), { timeout: 3000 });
  });

  it("nothing private is asked for while /api/me has not answered", async () => {
    serve({ "/api/me": never, "/api/state": never, "/content/content.json": () => json(bundle), "/api/plan/private": () => json(privatePlan) });
    await mount();
    await new Promise((r) => setTimeout(r, 100));
    expect(calls).not.toContain("/api/plan/private");
    expect(priv.status).toBe("loading");
  });
});
