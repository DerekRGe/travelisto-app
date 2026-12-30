// @vitest-environment jsdom
/** C2: every proposal card states its rule, who has answered, and how it closed. D4: the Home strip. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "@/shared/api";
import type { Changeset } from "@/shared/schema";
import { ApprovalCard } from "./ApprovalCard";
import { PendingApprovals } from "./PendingApprovals";
import { tripSettings } from "@/shared/trip-settings";
import type { ContentData, ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const PUB = "2026-12-05T02:00:00.000Z";
const H = 3_600_000;
const clock = vi.hoisted(() => ({ now: 0 }));
const state = vi.hoisted(() => ({ approvals: [] as Approval[], me: "Blair" as string | null, write: vi.fn(), approve: vi.fn(), changesets: [] as ContentData["changesets"], legacy: false, triage: undefined as { enabled: boolean; scheduled?: boolean; by_hand?: boolean } | undefined }));

vi.mock("@/lib/clock", () => ({ useNow: () => clock.now, useToday: () => "2026-12-05", onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/lib/people", () => ({
  useOptionalPeople: () => null,
  usePeople: () => ({
    me: state.me ? { name: state.me } : null,
    isMe: (_id?: string, name?: string) => !!state.me && name === state.me,
    isTraveler: !!state.me,
    travelers: ["Alex", "Blair", "Casey"],
    readOnly: false,
    state: { backlog: [], proposals: [], triage: state.triage && { running: false, ...state.triage } },
    approvalsFor: (id: string) => state.approvals.filter((a) => a.changeset_id === id),
    commentsFor: () => [],
    approve: state.approve,
    write: state.write,
  } satisfies PeopleData),
} satisfies PeopleMock));
// A proposal published before the 48-hour rule: the rule gives it no close time (it waits for all three).
vi.mock("@/lib/trip", async (orig) => {
  const m = await orig<typeof import("@/lib/trip")>();
  return {
    ...m,
    changesetState: (...args: Parameters<typeof m.changesetState>) => {
      const st = m.changesetState(...args);
      return state.legacy ? { ...st, rule: { ...st.rule, legacy: true, needsAll: true, closesAt: undefined } } : st;
    },
  };
});
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { changesets: state.changesets } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useItemIndex: () => new Map(), KIND_META: {} } satisfies ItemsMock));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("@/components/CommentThread", () => ({ CommentThread: () => null }));
vi.mock("@/components/DocContent", () => ({ DocContent: () => null }));

afterEach(() => {
  cleanup();
  state.approvals = [];
  state.me = "Blair";
  state.write.mockReset();
  state.legacy = false;
  state.approve.mockReset();
  state.triage = undefined;
});

const cs = (over: Partial<Changeset> = {}): Changeset => ({ id: "2026-12-05-01", date: "2026-12-05", title: "Add a stop", backlog_ids: [], affects: [], html: "", published: PUB, ...over });
const ans = (user: string, decision: Approval["decision"], choice?: string): Approval => ({ changeset_id: "2026-12-05-01", user, decision, choice, created_at: "2026-12-05T03:00:00Z" });
const card = (c: Changeset) => render(<MemoryRouter><ApprovalCard cs={c} /></MemoryRouter>);
const rule = (container: HTMLElement) => container.querySelector("[data-rule]");

describe("ApprovalCard", () => {
  it("a proposal from before the post-trip rule needs all three and says it expired when they didn't", () => {
    const old = { published: "2026-11-18T12:00:00Z", date: "2026-11-18" };
    clock.now = Date.parse("2026-11-18T13:00:00Z");
    state.approvals = [ans("Alex", "approve")];
    let r = card(cs(old));
    expect(rule(r.container)?.textContent).toMatch(/^This goes into the draft only if all three of you approve by /);
    cleanup();
    clock.now = Date.parse("2026-11-26T01:00:00Z");
    r = card(cs(old));
    expect(rule(r.container)?.textContent).toBe("Expired — it wasn't approved in time");
  });

  it("says the majority rule in one sentence, first, and that waiting is not approval; no 'approved' count; who has answered as avatars", () => {
    clock.now = Date.parse(PUB) + H;
    state.approvals = [ans("Alex", "approve")];
    const { container } = card(cs());
    // More than a day out: the date only, no converted clock time.
    expect(rule(container)?.textContent).toMatch(/^If more of you approve than ask for changes by \D+ \d+ \D+, this goes into the draft\. If nobody has answered, it waits\.$/);
    expect(rule(container)?.getAttribute("data-rule")).toBe("open");
    // The sentence comes before the summary and the answers.
    expect(container.querySelector("article > [data-rule]")).toBe(container.querySelector("article > header")?.nextElementSibling);
    expect(screen.queryByText(/of 3 approved/)).toBeNull();
    expect(screen.getByText("Alex: approved")).toBeTruthy();
    expect(screen.getByText("Casey: waiting")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Approve/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Ask for changes/ })).toBeTruthy();
  });

  it("gives a clock time only inside the last 24 hours", () => {
    clock.now = Date.parse(PUB) + 43 * H;
    const { container } = card(cs());
    expect(rule(container)?.textContent).toMatch(/^If more of you approve than ask for changes by \d.* (today|tomorrow), this goes into the draft\. If nobody has answered, it waits\.$/);
  });

  it("a proposal about a dated day closes at the end of that day in trip time, not a converted clock time", () => {
    clock.now = Date.parse(PUB) + H;
    state.approvals = [ans("Alex", "approve")];
    const { container } = card(cs({ affects: ["/itinerary/2026-12-06"] }));
    expect(rule(container)?.textContent).toBe(`If more of you approve than ask for changes by the end of Sun 6 Dec (${tripSettings().country} time), this goes into the draft. If nobody has answered, it waits.`);
  });

  it("a proposal from before the post-trip rule (no deadline) says it needs all three", () => {
    clock.now = Date.parse(PUB) + H;
    state.legacy = true;
    const { container } = card(cs());
    expect(rule(container)?.textContent).toBe("This goes into the draft once all three of you approve.");
    state.legacy = false;
  });

  it("a group decision says when it closes and that most picks win", () => {
    clock.now = Date.parse(PUB) + H;
    const { container } = card(cs({ options: [{ id: "a", title: "Alpha", affects: [] }, { id: "b", title: "Beta", affects: [] }] }));
    expect(rule(container)?.textContent).toMatch(/^Closes on \D+ \d+ \D+ — the option with the most picks wins\.$/);
  });

  it("says who put it on hold", () => {
    clock.now = Date.parse(PUB) + H;
    state.approvals = [ans("Casey", "changes")];
    const { container } = card(cs());
    expect(rule(container)?.textContent).toBe("On hold: Casey asked for changes, and as many asked as approved. It goes into the draft once more of you approve.");
  });

  it("shows how it closed: waiting for answers, most approved, all three approved, or closed unapproved at the end of its day", () => {
    // Nobody has answered when the 48 hours are up: it neither passes nor expires.
    clock.now = Date.parse(PUB) + 49 * H;
    let r = card(cs());
    expect(rule(r.container)?.textContent).toBe("Waiting for answers. It goes into the draft as soon as more of you approve than ask for changes.");
    cleanup();

    // Two approved and one stayed quiet: it passes at the close.
    state.approvals = [ans("Alex", "approve"), ans("Blair", "approve")];
    clock.now = Date.parse(PUB) + 49 * H;
    r = card(cs());
    expect(rule(r.container)?.textContent).toBe("Passed — 2 of 3 approved");
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    cleanup();

    state.approvals = [ans("Alex", "approve"), ans("Blair", "approve"), ans("Casey", "approve")];
    clock.now = Date.parse(PUB) + 2 * H;
    r = card(cs());
    expect(rule(r.container)?.textContent).toBe("Passed — all three approved");
    cleanup();

    state.approvals = [ans("Casey", "changes")];
    clock.now = Date.parse("2026-12-08T00:00:00Z");
    r = card(cs({ affects: ["/itinerary/2026-12-06"] }));
    expect(rule(r.container)?.textContent).toBe("Closed — Casey asked for changes and the day ended first, so nothing changed");
    cleanup();

    state.approvals = [];
    r = card(cs({ affects: ["/itinerary/2026-12-06"] }));
    expect(rule(r.container)?.textContent).toBe("Closed — it wasn't approved before the day ended, so nothing changed");
  });

  it("an already-decided proposal still reads as in the plan", () => {
    clock.now = Date.parse(PUB) + H;
    card(cs({ accepted_on: "2026-12-05" }));
    expect(screen.getAllByText("In the plan").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
  });

  it.each([
    ["a change wakes the assistant", { enabled: true }, "That's everyone: Alpha. It goes into the draft shortly."],
    ["only its schedule runs it", { enabled: false, scheduled: true }, "That's everyone: Alpha. Next, it goes into the draft."],
    ["no assistant runs", { enabled: false, by_hand: true }, "That's everyone: Alpha. A trip owner adds it to the draft next."],
  ])("the pick that matches everyone's says when it goes in: %s", (_how, triage, message) => {
    clock.now = Date.parse(PUB) + H;
    state.triage = triage;
    state.approvals = [ans("Alex", "choose", "a"), ans("Casey", "choose", "a")];
    card(cs({ options: [{ id: "a", title: "Alpha", affects: [] }, { id: "b", title: "Beta", affects: [] }] }));
    fireEvent.click(screen.getAllByRole("button", { name: "Choose" })[0]);
    expect(state.approve).toHaveBeenCalledWith("2026-12-05-01", "choose", undefined, "a", { toast: message });
  });

  it("lets me take my answer back while it's open", () => {
    clock.now = Date.parse(PUB) + H;
    state.approvals = [ans("Blair", "approve")];
    card(cs());
    fireEvent.click(screen.getByRole("button", { name: /Take back my answer/ }));
    expect(state.write).toHaveBeenCalledWith(expect.anything(), { changeset_id: "2026-12-05-01" }, expect.objectContaining({ toast: "Answer taken back." }));
  });

  it("a group decision past its deadline with a tie says so", () => {
    clock.now = Date.parse(PUB) + 50 * H;
    state.approvals = [ans("Alex", "choose", "a"), ans("Casey", "choose", "b")];
    const { container } = card(cs({ options: [{ id: "a", title: "Alpha", affects: [] }, { id: "b", title: "Beta", affects: [] }] }));
    expect(rule(container)?.textContent).toBe("Tied: Alpha and Beta. It stays open until someone changes their pick.");
    expect(screen.getAllByRole("button", { name: /Choose/ }).length).toBe(2);
  });
});

describe("where no assistant runs (roadmap G.9)", () => {
  it("an open proposal and Home's strip say when it passes, never that it goes into the draft", () => {
    clock.now = Date.parse(PUB) + H;
    const said = () => {
      const texts = [[], [ans("Casey", "changes")]].map((answers) => {
        state.approvals = answers;
        const text = rule(card(cs()).container)?.textContent;
        cleanup();
        return text;
      });
      state.approvals = [];
      state.changesets = [cs()];
      const home = render(<MemoryRouter><PendingApprovals /></MemoryRouter>).container.querySelector("[data-deadline]")?.textContent;
      cleanup();
      return [...texts, home];
    };
    const mask = (texts: (string | null | undefined)[]) => texts.map((x) => x?.replace(/by .*?(?=, this|$)/, "by DAY"));
    expect(mask(said())).toEqual([
      "If more of you approve than ask for changes by DAY, this goes into the draft. If nobody has answered, it waits.",
      "On hold: Casey asked for changes, and as many asked as approved. It goes into the draft once more of you approve.",
      "Next one can go into the draft by DAY",
    ]);
    state.triage = { enabled: false, by_hand: true };
    expect(mask(said())).toEqual([
      "If more of you approve than ask for changes by DAY, this passes. If nobody has answered, it waits.",
      "On hold: Casey asked for changes, and as many asked as approved. It passes once more of you approve.",
      "Next one can pass by DAY",
    ]);
  });

  it("the last approval, and a proposal that passed days ago, name the trip owner", () => {
    state.triage = { enabled: false, by_hand: true };
    clock.now = Date.parse(PUB) + H;
    state.approvals = [ans("Alex", "approve"), ans("Casey", "approve")];
    card(cs());
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    expect(state.approve.mock.calls[0].at(-1)).toEqual({ toast: "Approved. That's all three: it passes. A trip owner adds it to the draft next." });
    cleanup();
    state.approvals.push(ans("Blair", "approve"));
    clock.now = Date.parse("2026-12-09T04:00:00Z");
    const waiting = card(cs()).container.querySelector("[data-passed-waiting]");
    expect(waiting?.textContent).toBe("Passed more than 3 days ago, and it is not in the draft yet. A trip owner can make the change in Edit plan, then publish.");
  });
});

describe("PendingApprovals", () => {
  it("shows the count and the nearest deadline, linking to that proposal", () => {
    clock.now = Date.parse(PUB) + 43 * H;
    state.changesets = [cs(), cs({ id: "2026-12-05-02", published: "2026-12-05T10:00:00Z" }), cs({ id: "old", accepted_on: "2026-11-01" })];
    render(<MemoryRouter><PendingApprovals /></MemoryRouter>);
    expect(screen.getByText("2 proposals need your answer")).toBeTruthy();
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("/approvals#2026-12-05-01");
    expect(link.querySelector("[data-deadline]")?.textContent).toMatch(/^Next one can go into the draft by \d.* (today|tomorrow)$/);
    // The deadline wraps rather than being cut off.
    expect(link.querySelector("[data-deadline]")?.closest(".truncate, .line-clamp-2")).toBeNull();
  });

  it("renders nothing once I've answered, and nothing for family", () => {
    clock.now = Date.parse(PUB) + H;
    state.changesets = [cs()];
    state.approvals = [ans("Blair", "approve")];
    const a = render(<MemoryRouter><PendingApprovals /></MemoryRouter>);
    expect(a.container.textContent).toBe("");
    cleanup();
    state.approvals = [];
    state.me = null;
    const b = render(<MemoryRouter><PendingApprovals /></MemoryRouter>);
    expect(b.container.textContent).toBe("");
  });

  it("a proposal that passed and is still not in the draft says so after three days, and what a trip owner can do by hand (roadmap O.10g)", () => {
    state.approvals = [ans("Alex", "approve"), ans("Blair", "approve"), ans("Casey", "approve")];
    // Passed when the last answer came in (03:00 on the 12th): two days later it is not named yet.
    clock.now = Date.parse("2026-12-07T04:00:00Z");
    let r = card(cs());
    expect(r.container.querySelector("[data-passed-waiting]")).toBeNull();
    cleanup();
    clock.now = Date.parse("2026-12-09T04:00:00Z");
    r = card(cs());
    const waiting = r.container.querySelector("[data-passed-waiting]");
    expect(waiting?.textContent).toBe("Passed more than 3 days ago, and Robotita has not added it to the draft yet. A trip owner can make the change by hand in Edit plan, then publish.");
    expect(waiting?.querySelector("button")?.textContent).toBe("Robotita");
    cleanup();
    // One already in the plan has nothing to wait for.
    r = card(cs({ accepted_on: "2026-12-06" }));
    expect(r.container.querySelector("[data-passed-waiting]")).toBeNull();
  });
});
