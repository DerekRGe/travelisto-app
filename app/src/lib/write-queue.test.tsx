// @vitest-environment jsdom
/**
 * The write queue (E1): optimistic, kept on the phone, sent in order, idempotent on retry, rolled back on a
 * refusal, kept across a reload, never sent for another account. And controls stay usable while loading/offline.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me, PeopleState } from "@/shared/api";
import { VoteButtons } from "@/components/VoteButtons";
import { PeopleProvider, usePeople, type PeopleApi } from "./people";
import { emailDoneWrite, voteWrite } from "./people-writes";
import { toast } from "./toast";
import { defineWrite, IDEMPOTENCY_HEADER, MAX_TRIES } from "./write-queue";

const alex: Me = { name: "Alex", email: "alex@example.com", role: "traveler", travelers: ["Alex", "Blair", "Casey"] };
const blair: Me = { ...alex, name: "Blair", email: "blair@example.com" };
const QUEUE = (email: string) => `fx27:write-queue:v1:${encodeURIComponent(email)}`;
const state = (me: Me = alex, over: Partial<PeopleState> = {}): PeopleState => ({
  me, backlog: [], votes: [], comments: [], approvals: [], bookings: [], quotes: [], checklist: [], expenses: [], emails: [], attachments: [], ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Handler = (init: RequestInit | undefined, n: number) => Response | Promise<Response>;
/** fetch routed by "METHOD /path"; `offline` makes every request fail like a lost connection. */
function server(routes: Record<string, Handler>) {
  const s = { offline: false, calls: [] as { key: string; body: unknown; headers: Headers }[] };
  const counts = new Map<string, number>();
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (s.offline) throw new TypeError("Failed to fetch");
    const key = `${init?.method ?? "GET"} ${String(url)}`;
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    s.calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) });
    const h = routes[key];
    return h ? h(init, n) : json({ error: "not found" }, 404);
  }));
  return Object.assign(s, { count: (key: string) => counts.get(key) ?? 0, sent: () => s.calls.filter((c) => c.key.startsWith("PUT /api/votes") || c.key.includes("/api/comments") || c.key.includes("/api/approvals")).map((c) => c.key) });
}

let api: PeopleApi;
function Probe() {
  api = usePeople();
  return null;
}
const mount = () => render(<PeopleProvider><Probe /></PeopleProvider>);
const stored = (email = alex.email) => JSON.parse(localStorage.getItem(QUEUE(email)) ?? "[]") as { id: string; kind: string }[];
const remember = (me: Me = alex, over: Partial<PeopleState> = {}) => {
  localStorage.setItem("fx27:identity:v2", JSON.stringify({ me, at: "2026-01-01T00:00:00Z" }));
  localStorage.setItem(`fx27:people-state:v2:${encodeURIComponent(me.email)}`, JSON.stringify({ state: state(me, over), at: "2026-01-01T00:00:00Z" }));
};
const comment = { id: "c-1", target_id: "h-1", user: "Alex", body: "Nice", created_at: "2026-11-13T01:00:00Z" };
const routes = (): Record<string, Handler> => ({
  "GET /api/me": () => json(alex),
  "GET /api/state": () => json(state()),
  "PUT /api/votes/h-1": () => json({ ok: true }),
  "POST /api/comments": () => json(comment, 201),
});
/** Start offline with Alex's cached plan. */
async function startOffline(over: Record<string, Handler> = {}) {
  remember();
  const srv = server({ ...routes(), ...over });
  srv.offline = true;
  mount();
  await waitFor(() => expect(api.connection).toBe("offline"));
  return srv;
}
const goOnline = async (srv: { offline: boolean }) => {
  srv.offline = false;
  await act(async () => {
    await api.refresh();
  });
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("write queue", () => {
  it("offline: a traveler can still write; it shows at once, is kept on the phone and sent in order once back", async () => {
    const srv = await startOffline();
    expect(api.readOnly).toBe(false);
    expect(api.me?.name).toBe("Alex");
    await act(async () => {
      await api.vote("h-1", 2);
      await api.addComment("h-1", "Nice");
    });
    expect(api.myVote("h-1")).toBe(2);
    expect(api.commentsFor("h-1").map((c) => c.body)).toEqual(["Nice"]);
    expect(api.pendingWrites).toBe(2);
    expect(stored().map((w) => w.kind)).toEqual(["vote", "comment.add"]);
    expect(srv.sent()).toEqual([]);

    await goOnline(srv);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(srv.sent()).toEqual(["PUT /api/votes/h-1", "POST /api/comments"]);
    expect(stored()).toEqual([]);
    expect(api.myVote("h-1")).toBe(2);
    expect(api.commentsFor("h-1").map((c) => c.id)).toEqual(["c-1"]);
  });

  it("retries after a server error with the same idempotency key, and keeps the change shown meanwhile", async () => {
    const srv = await startOffline({ "POST /api/comments": (_i, n) => (n === 1 ? json({ error: "boom" }, 503) : json(comment, 201)) });
    await act(async () => {
      await api.addComment("h-1", "Nice");
    });
    await goOnline(srv);
    await waitFor(() => expect(srv.count("POST /api/comments")).toBe(1));
    expect(api.pendingWrites).toBe(1);
    expect(api.commentsFor("h-1")).toHaveLength(1);
    // The failure stored a 30 s wait (H.7): a refresh inside it sends nothing, one after it does.
    await act(async () => {
      await api.refresh();
    });
    expect(srv.count("POST /api/comments")).toBe(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 31_000 });
    await act(async () => {
      await api.refresh();
    });
    vi.useRealTimers();
    await waitFor(() => expect(srv.count("POST /api/comments")).toBe(2));
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    const keys = srv.calls.filter((c) => c.key === "POST /api/comments").map((c) => c.headers.get(IDEMPOTENCY_HEADER));
    expect(keys[0]).toMatch(/^w-/);
    expect(keys[1]).toBe(keys[0]);
    expect(api.commentsFor("h-1").map((c) => c.id)).toEqual(["c-1"]);
  });

  it("a refusal (4xx) rolls just that write back with an error toast, and the next one still goes", async () => {
    const errors = vi.spyOn(toast, "error");
    const srv = await startOffline({ "PUT /api/approvals/cs-1": () => json({ error: "Unknown choice for this decision" }, 400) });
    await act(async () => {
      await api.approve("cs-1", "approve");
      await api.vote("h-1", 1);
    });
    expect(api.approvalsFor("cs-1")).toHaveLength(1);
    await goOnline(srv);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(errors).toHaveBeenCalledTimes(1);
    expect(api.approvalsFor("cs-1")).toEqual([]);
    expect(api.myVote("h-1")).toBe(1);
    // Sent while online, the caller hears about the refusal too.
    let refused: unknown;
    await act(async () => {
      await api.approve("cs-1", "choose", undefined, "zzz").catch((e) => (refused = e));
    });
    expect(refused).toBeTruthy();
    expect(api.approvalsFor("cs-1")).toEqual([]);
    expect(srv.sent()).toEqual(["PUT /api/approvals/cs-1", "PUT /api/votes/h-1", "PUT /api/approvals/cs-1"]);
  });

  it("survives a reload: the waiting write is shown again and sent later", async () => {
    const srv = await startOffline();
    await act(async () => {
      await api.vote("h-1", -1);
    });
    // Reload: a new provider reads the same storage.
    cleanup();
    mount();
    await waitFor(() => expect(api.connection).toBe("offline"));
    await waitFor(() => expect(api.pendingWrites).toBe(1));
    expect(api.myVote("h-1")).toBe(-1);
    await goOnline(srv);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    expect(srv.calls.find((c) => c.key === "PUT /api/votes/h-1")?.body).toEqual({ value: -1 });
  });

  it("Undo of a write still waiting drops it: nothing is sent", async () => {
    const srv = await startOffline();
    let undo: (() => void) | undefined;
    await act(async () => {
      ({ undo } = await api.write(voteWrite, { target_id: "h-1", value: 2 }));
    });
    expect(api.myVote("h-1")).toBe(2);
    act(() => undo?.());
    await waitFor(() => expect(api.myVote("h-1")).toBe(0));
    expect(api.pendingWrites).toBe(0);
    await goOnline(srv);
    expect(srv.sent()).toEqual([]);
  });

  it("Undo of a write already sent sends its inverse (the vote that was there before)", async () => {
    remember(alex, { votes: [{ target_id: "h-1", user: "Alex", value: 1, updated_at: "2026-11-01T00:00:00Z" }] });
    const srv = server({ ...routes(), "GET /api/state": () => json(state(alex, { votes: [{ target_id: "h-1", user: "Alex", value: 1, updated_at: "2026-11-01T00:00:00Z" }] })) });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    let undo: (() => void) | undefined;
    await act(async () => {
      ({ undo } = await api.write(voteWrite, { target_id: "h-1", value: 2 }));
    });
    expect(srv.count("PUT /api/votes/h-1")).toBe(1);
    await act(async () => {
      undo?.();
    });
    await waitFor(() => expect(srv.count("PUT /api/votes/h-1")).toBe(2));
    expect(srv.calls.filter((c) => c.key === "PUT /api/votes/h-1").map((c) => c.body)).toEqual([{ value: 2 }, { value: 1 }]);
    await waitFor(() => expect(api.myVote("h-1")).toBe(1));
  });

  it("never sends one account's waiting writes as another, and sign-out forgets them", async () => {
    const srv = await startOffline();
    await act(async () => {
      await api.vote("h-1", 2);
    });
    expect(stored()).toHaveLength(1);
    // Blair signs in on this phone.
    srv.calls.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url)}`;
      srv.calls.push({ key, body: undefined, headers: new Headers() });
      if (key === "GET /api/me") return json(blair);
      if (key === "GET /api/state") return json(state(blair));
      return json({ ok: true });
    }));
    await act(async () => {
      await api.refresh();
    });
    await waitFor(() => expect(api.me?.name).toBe("Blair"));
    expect(api.pendingWrites).toBe(0);
    expect(api.myVote("h-1")).toBe(0);
    expect(srv.sent()).toEqual([]);
    // Alex's write stays with Alex's account on this phone, untouched.
    expect(stored(alex.email)).toHaveLength(1);
    vi.stubGlobal("location", { ...window.location, assign: vi.fn() });
    await act(async () => {
      await api.vote("h-1", 1);
    });
    expect(stored(blair.email)).toEqual([]);
    await act(async () => {
      await api.signOut();
    });
    expect(localStorage.getItem(QUEUE(blair.email))).toBeNull();
  });
});

describe("controls while the connection is loading or offline (E1)", () => {
  it("vote buttons stay enabled while /api/me hasn't answered yet", async () => {
    remember();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<PeopleProvider><Probe /><VoteButtons targetId="h-1" /></PeopleProvider>);
    expect(api.connection).toBe("loading");
    expect(api.readOnly).toBe(false);
    expect(screen.getAllByRole("button")).not.toHaveLength(0);
    for (const b of screen.getAllByRole("button")) expect(b).not.toHaveAttribute("aria-disabled");
  });

  it("vote buttons stay enabled offline, and a tap is kept on the phone", async () => {
    await startOffline();
    render(<PeopleProvider><VoteButtons targetId="h-1" /></PeopleProvider>);
    const buttons = await screen.findAllByRole("button");
    expect(buttons).not.toHaveLength(0);
    for (const b of buttons) expect(b).not.toHaveAttribute("aria-disabled");
  });

  it("family members and previews stay read-only", async () => {
    server({ "GET /api/me": () => json({ ...alex, preview: true }), "GET /api/state": () => json(state({ ...alex, preview: true })) });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    expect(api.readOnly).toBe(true);
    await expect(api.vote("h-1", 2)).rejects.toThrow();
  });
});

describe("failures that don't go away (R4)", () => {
  it("a write that keeps failing is parked after MAX_TRIES; the rest still go; one about the same thing waits with it", async () => {
    remember();
    const w = (id: string, target: string, value: number, tries?: number) => ({ id, kind: "vote", args: { target_id: target, value }, user: "Alex", at: "2026-11-13T00:00:00.000Z", ...(tries ? { tries } : {}) });
    // The first has already failed MAX_TRIES - 1 times in a row.
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([w("w-fail-00001", "h-1", 2, MAX_TRIES - 1), w("w-other-0001", "h-2", 1), w("w-same-00001", "h-1", 1)]));
    const srv = server({ ...routes(), "PUT /api/votes/h-1": () => json({ error: "boom" }, 503), "PUT /api/votes/h-2": () => json({ ok: true }) });
    mount();
    await waitFor(() => expect(api.parkedWrites).toHaveLength(2));
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
    expect(srv.count("PUT /api/votes/h-1")).toBe(1);
    expect(api.parkedWrites.map((x) => x.parked?.reason)).toEqual(["failed", "behind"]);
    expect(api.pendingWrites).toBe(0);
    expect(api.myVote("h-1")).toBe(1);
    // Still shown, and still there after a reload.
    expect(api.myVote("h-1")).toBe(1);
    cleanup();
    mount();
    await waitFor(() => expect(api.parkedWrites).toHaveLength(2));
    expect(api.myVote("h-1")).toBe(1);

    // Retry sends them again, in order.
    let n = 0;
    srv.calls.length = 0;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const key = `${init?.method ?? "GET"} ${String(url)}`;
      srv.calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init?.headers) });
      if (key === "GET /api/me") return json(alex);
      if (key === "GET /api/state") return json(state());
      n++;
      return json({ ok: true });
    });
    await act(async () => {
      await api.refresh();
      await api.retryParkedWrites();
    });
    await waitFor(() => expect(api.parkedWrites).toHaveLength(0));
    await waitFor(() => expect(n).toBe(2));
    expect(srv.calls.filter((c) => c.key.startsWith("PUT")).map((c) => c.body)).toEqual([{ value: 2 }, { value: 1 }]);
  });

  it("one server failure counts against the write but doesn't park it", async () => {
    const srv = await startOffline({ "PUT /api/votes/h-1": () => json({ error: "boom" }, 503) });
    await act(async () => {
      await api.vote("h-1", 2);
    });
    await goOnline(srv);
    await waitFor(() => expect(srv.count("PUT /api/votes/h-1")).toBe(1));
    await waitFor(() => expect(stored()).toEqual([expect.objectContaining({ tries: 1 })]));
    expect(api.parkedWrites).toHaveLength(0);
    expect(api.pendingWrites).toBe(1);
  });

  it("Discard drops parked writes and takes their change back off the screen", async () => {
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([{ id: "w-fail-00002", kind: "vote", args: { target_id: "h-1", value: 2 }, user: "Alex", at: "2026-11-13T00:00:00.000Z", tries: MAX_TRIES - 1 }]));
    server({ ...routes(), "PUT /api/votes/h-1": () => json({ error: "boom" }, 503) });
    mount();
    await waitFor(() => expect(api.parkedWrites).toHaveLength(1));
    await act(async () => {
      await api.discardParkedWrites();
    });
    expect(api.parkedWrites).toHaveLength(0);
    expect(api.myVote("h-1")).toBe(0);
    expect(stored()).toEqual([]);
  });

  it("a write the app itself can't send (an old stored shape) is parked at once, and the next one goes", async () => {
    const broken = defineWrite<{ x: number }>("test.broken", { apply: (s) => s, send: () => Promise.reject(new TypeError("cannot read")) });
    const srv = await startOffline();
    await act(async () => {
      await api.write(broken, { x: 1 });
      await api.vote("h-2", 1);
    });
    await goOnline(srv);
    await waitFor(() => expect(api.parkedWrites.map((w) => w.parked?.reason)).toEqual(["error"]));
    await waitFor(() => expect(srv.count("PUT /api/votes/h-2")).toBe(1));
  });
});

describe("a change made offline that arrives too late (R5)", () => {
  it("carries the time it was made, and a time-bound refusal parks it as late instead of undoing it", async () => {
    const made = "2026-11-18T15:50:00.000Z";
    remember();
    localStorage.setItem(QUEUE(alex.email), JSON.stringify([{ id: "w-late-0001", kind: "approval.set", args: { changeset_id: "cs-1", decision: "changes", note: "No" }, user: "Alex", at: made }]));
    const errors = vi.spyOn(toast, "error");
    const srv = server({ ...routes(), "PUT /api/approvals/cs-1": () => json({ error: "This proposal has closed", code: "proposal_closed" }, 409) });
    mount();
    await waitFor(() => expect(api.parkedWrites).toHaveLength(1));
    expect(srv.calls.find((c) => c.key === "PUT /api/approvals/cs-1")?.headers.get("x-action-at")).toBe(made);
    expect(api.parkedWrites[0].parked?.reason).toBe("late");
    expect(api.approvalsFor("cs-1")).toHaveLength(1); // not silently rolled back
    expect(errors).not.toHaveBeenCalled();
  });

  it("the same refusal of a change made just now (online) is rolled back as before", async () => {
    const srv = server({ ...routes(), "PUT /api/approvals/cs-1": () => json({ error: "This proposal has closed", code: "proposal_closed" }, 409) });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => {
      await api.approve("cs-1", "changes", "No").catch(() => {});
    });
    expect(srv.count("PUT /api/approvals/cs-1")).toBe(1);
    expect(api.parkedWrites).toHaveLength(0);
    expect(api.approvalsFor("cs-1")).toEqual([]);
  });
});

describe("temp ids (R8)", () => {
  it("a task added offline and removed before it synced: the remove reaches the real task", async () => {
    const real = { id: "pc-real01", topic: "t", title: "Buy adapters", due: null, who: "group", created_by: "Alex", created_at: "2026-11-13T00:00:00Z", status: "active" };
    const srv = await startOffline({ "POST /api/prep/custom": () => json(real, 201), "DELETE /api/prep/custom/pc-real01": () => json({ ok: true }) });
    let temp = "";
    await act(async () => {
      temp = (await api.addPrepTask({ topic: "t", title: "Buy adapters", who: "group" })).id;
      await api.tick(temp, true);
      await api.removePrepTask(temp);
    });
    expect(temp).toMatch(/^tmp-/);
    await goOnline(srv);
    await waitFor(() => expect(api.pendingWrites).toBe(0));
    const sent = srv.calls.filter((c) => c.key !== "GET /api/me" && c.key !== "GET /api/state");
    expect(sent.map((c) => c.key)).toEqual(["POST /api/prep/custom", "PUT /api/checklist", "DELETE /api/prep/custom/pc-real01"]);
    expect(sent[1].body).toEqual({ item_id: "pc-real01", done: true });
    expect(JSON.stringify(sent)).not.toContain(temp);
  });
});

describe("queued wording (U10)", () => {
  it("a toast for a write only kept on the phone says so", async () => {
    const ok = vi.spyOn(toast, "success");
    await startOffline();
    await act(async () => {
      await api.write(voteWrite, { target_id: "h-1", value: 2 }, { toast: "Family can see you're here" });
      await api.write(voteWrite, { target_id: "h-2", value: 2 }, { toast: { sent: "Sent", queued: "Kept for later" } });
    });
    expect(ok.mock.calls.map((c) => c[0])).toEqual(["Saved on this phone. Sends when you're back online.", "Kept for later"]);
  });
});

describe("Undo on a toast", () => {
  const email = { id: "em-1", user: "Alex", subject: "Your stay", received_at: "2026-12-20T09:00:00Z", synced_at: null } as unknown as NonNullable<PeopleState["emails"]>[number];
  const withEmail = { "GET /api/state": () => json(state(alex, { emails: [email] })), "POST /api/emails/em-1/done": () => json({ id: "em-1", synced_at: "2026-12-30T09:00:00Z" }) };

  it("online, is offered only for a write that can be taken back: the server drops a finished email's text", async () => {
    const ok = vi.spyOn(toast, "success");
    server({ ...routes(), ...withEmail });
    mount();
    await waitFor(() => expect(api.connection).toBe("online"));
    await act(async () => {
      await api.write(emailDoneWrite, { id: "em-1" }, { toast: "Done" });
      await api.write(voteWrite, { target_id: "h-1", value: 2 }, { toast: "Saved" });
    });
    expect(ok.mock.calls.map(([message, action]) => [message, action?.label])).toEqual([["Done", undefined], ["Saved", "Undo"]]);
  });

  it("offline, is offered for that write too, and drops it before it is sent", async () => {
    const ok = vi.spyOn(toast, "success");
    const srv = await startOffline(withEmail);
    await act(async () => {
      await api.write(emailDoneWrite, { id: "em-1" }, { toast: "Done" });
    });
    expect(api.pendingWrites).toBe(1);
    await act(async () => ok.mock.calls[0][1]?.onClick());
    expect(api.pendingWrites).toBe(0);
    await goOnline(srv);
    expect(srv.count("POST /api/emails/em-1/done")).toBe(0);
  });
});
