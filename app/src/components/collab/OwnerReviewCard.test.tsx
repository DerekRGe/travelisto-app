// @vitest-environment jsdom
/** Roadmap 5.8: the owner's review card. Travelers see it read-only; an owner approves or declines it and sees what changes. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "@/shared/api";
import type { Changeset } from "@/shared/schema";
import { resolveRoles } from "@/shared/theme";
import { NEUTRAL_THEME } from "@/shared/theme-presets";
import { ownArtLook, OWN_BACKDROP, OWN_MARK_HILL } from "@/test/own-art-look";
import { OwnerReviewCard } from "./OwnerReviewCard";
import { suggestedStart } from "@/pages/LookPage";
import { expectSentenceCase } from "@/test/sentence-case";
import type { ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const PUB = "2026-12-05T02:00:00.000Z";
const clock = vi.hoisted(() => ({ now: 0 }));
const state = vi.hoisted(() => ({ approvals: [] as Approval[], me: "Blair" as string | null, admin: false, byHand: false, approve: vi.fn() }));

vi.mock("@/lib/clock", () => ({ useNow: () => clock.now, useToday: () => "2026-12-05", onClock: () => () => {}, onWake: () => () => {} }));
vi.mock("@/lib/people", () => ({
  useOptionalPeople: () => null,
  usePeople: () => ({
    me: state.me ? { name: state.me, admin: state.admin } : null,
    isMe: (_id?: string, name?: string) => !!state.me && name === state.me,
    isTraveler: !!state.me,
    travelers: ["Alex", "Blair", "Casey"],
    readOnly: false,
    state: { backlog: [], proposals: [], people: { "u-blair": { name: "Blair" } }, triage: { enabled: false, running: false, by_hand: state.byHand } },
    approvalsFor: (id: string) => state.approvals.filter((a) => a.changeset_id === id),
    commentsFor: () => [],
    approve: state.approve,
  } satisfies PeopleData),
} satisfies PeopleMock));
// The icon's PUT (roadmap 5.13): its own fake, with the same ApiError class the card checks against.
const net = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      message: string,
      public status: number,
    ) {
      super(message);
    }
  }
  return { ApiError, api: vi.fn(), toastError: vi.fn() };
});
vi.mock("@/lib/people-api", () => ({ api: net.api, ApiError: net.ApiError }));
vi.mock("@/lib/toast", () => ({ toast: { error: net.toastError, success: vi.fn() } }));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { changesets: [], days: [{ date: "2027-02-09", overnight: "h-1", stops: [] }] } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({
  useItemIndex: () => new Map([["h-1", { id: "h-1", kind: "hotel", name_en: "Quay Lodge", href: "/stays#h-1", item: { id: "h-1", nights: 2 } }]]),
  KIND_META: {},
} satisfies ItemsMock));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("@/components/CommentThread", () => ({ CommentThread: () => null }));
vi.mock("@/components/DocContent", () => ({ DocContent: () => null }));

afterEach(() => {
  cleanup();
  state.approvals = [];
  state.me = "Blair";
  state.admin = false;
  state.byHand = false;
  state.approve.mockReset();
  net.api.mockReset();
  net.toastError.mockReset();
});

const cs = (over: Partial<Changeset> = {}): Changeset => ({
  id: "2026-12-05-01",
  date: "2026-12-05",
  title: "Three nights at the lodge",
  backlog_ids: [],
  affects: ["h-1", "/itinerary/2027-02-09", "x-9"],
  html: "<p>One more night by the quay.</p>",
  published: PUB,
  decider: "owner",
  changes: [{ target: "h-1", field: "nights", to: "3" }, { target: "/itinerary/2027-02-09", field: "overnight", from: "the lodge", to: "the motel" }],
  ...over,
});
const card = (c: Changeset) => render(<MemoryRouter><OwnerReviewCard cs={c} /></MemoryRouter>);

describe("OwnerReviewCard", () => {
  it("shows a traveler what changes, read-only: waiting for the owner, no answer buttons", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs());
    expect(screen.getByText("Waiting for the owner")).toBeTruthy();
    expect(container.querySelector("[data-rule]")?.textContent).toContain("a trip owner decides it");
    // before → after: the current value from the plan, or the change's own `from`.
    const rows = [...container.querySelectorAll("[data-changes] li")];
    expect(rows.map((r) => [r.querySelector("[data-before]")?.textContent, r.querySelector("[data-after]")?.textContent])).toEqual([
      ["Now: 2", "Becomes: 3"],
      ["Now: the lodge", "Becomes: the motel"],
    ]);
    expect(rows[0].textContent).toContain("Quay Lodge");
    // affects not covered by a change: listed after "Also touches".
    expect(screen.getByText("Also touches")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ask for changes/ })).toBeNull();
  });

  it("leads with its title; who it is for and the date sit under it, in sentence case (roadmap R.2)", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs());
    const title = screen.getByRole("heading", { level: 3, name: "Three nights at the lodge" });
    expectSentenceCase(title);
    const line = title.nextElementSibling!;
    // A proposal that names no author says only what it is and when.
    expect(line.textContent).toBe("Proposal · 5 Dec 2026");
    expectSentenceCase(line);
    // The title is the card's first text: nothing sits over it.
    expect(container.textContent?.trimStart().startsWith("Three nights at the lodge")).toBe(true);
  });

  it("names who proposed it: the assistant through its tappable name, or the person by the name the roster gives their id", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ proposed_by: "triage" }));
    const line = screen.getByRole("heading", { level: 3, name: "Three nights at the lodge" }).nextElementSibling!;
    expect(line.textContent).toBe("Robotita proposed this · 5 Dec 2026");
    expect(line.querySelector("button")?.textContent).toBe("Robotita");
    cleanup();
    card(cs({ proposed_by: "u-blair" }));
    const person = screen.getByRole("heading", { level: 3, name: "Three nights at the lodge" }).nextElementSibling!;
    expect(person.textContent).toBe("Blair proposed this · 5 Dec 2026");
    expect(person.querySelector("button")).toBeNull();
    // An id nobody knows is "someone", never the id.
    cleanup();
    card(cs({ proposed_by: "u-gone" }));
    expect(screen.getByRole("heading", { level: 3, name: "Three nights at the lodge" }).nextElementSibling!.textContent).toBe("Someone proposed this · 5 Dec 2026");
    expect(container).toBeTruthy();
  });

  it("shows a change's field by its label and leaves out a field with no label, never the key", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ changes: [{ target: "h-1", field: "check_in", to: "2027-02-09" }, { target: "h-1", field: "no_such_column", to: "x" }] }));
    const heads = [...container.querySelectorAll("[data-changes] li > div:first-child")].map((d) => d.textContent);
    expect(heads[0]).toBe("Quay Lodge · check-in date");
    expect(heads[1]).toBe("Quay Lodge");
    expect(container.textContent).not.toContain("no_such_column");
  });

  it("lets an owner approve it, or decline it with an optional note", async () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.me = "Alex";
    state.admin = true;
    card(cs());
    expect(screen.getByText(/only a trip owner decides it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    expect(state.approve).toHaveBeenCalledWith("2026-12-05-01", "approve", undefined, undefined, expect.anything());
    await act(async () => {});
    // One name for the owner's "no": the group's own "Ask for changes" (docs: i18n/README, rule 11).
    fireEvent.click(screen.getByRole("button", { name: /Ask for changes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect(state.approve).toHaveBeenLastCalledWith("2026-12-05-01", "changes", undefined, undefined, expect.anything());
  });

  it("where no assistant runs, tells the owner to make the change, and the others that the owner will (roadmap G.9)", async () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.byHand = true;
    state.me = "Alex";
    state.admin = true;
    card(cs());
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    expect(state.approve.mock.calls[0].at(-1)).toEqual({ toast: "Approved. It is not in the plan yet: add it in Edit plan, then publish." });
    await act(async () => {});
    cleanup();
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "approve", created_at: "2026-12-05T03:00:00Z" }];
    expect(card(cs()).container.querySelector("[data-rule]")?.textContent).toBe("Alex approved it. A trip owner adds it to the draft next.");
  });

  it("says who decided once an owner has answered", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "changes", created_at: "2026-12-05T03:00:00Z" }];
    const { container } = card(cs());
    expect(screen.getByText("Changes requested")).toBeTruthy();
    expect(container.querySelector("[data-rule]")?.textContent).toBe("Alex asked for changes. The plan stays as it is.");
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "approve", created_at: "2026-12-05T03:00:00Z" }];
    cleanup();
    const again = card(cs());
    expect(again.container.querySelector("[data-rule]")?.textContent).toBe("Alex approved it. It reaches the draft next.");
  });

  it("a suggested look: swatches for everyone, and for the owner a link that opens the picker on it", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ look: NEUTRAL_THEME }));
    expect(container.querySelector("[data-look-swatches]")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open in the picker" })).toBeNull();
    cleanup();
    state.me = "Alex";
    state.admin = true;
    card(cs({ look: NEUTRAL_THEME }));
    expect(screen.getByRole("link", { name: "Open in the picker" }).getAttribute("href")).toBe("/look?suggestion=2026-12-05-01");
  });

  it("a suggested look with its own art (roadmap 5.17): its emblem and a sample of its backdrop beside the swatches; none for a look without", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ look: ownArtLook() }));
    const emblem = screen.getByRole("img", { name: "Emblem made for this trip" });
    expect(emblem.querySelector(`path[d="${OWN_MARK_HILL}"]`)).not.toBeNull();
    // In the suggested look's own colours, not the page's.
    expect(emblem.querySelector("rect")?.getAttribute("fill")).toBe(resolveRoles(ownArtLook(), "light")["accent-fill"]);
    const sample = screen.getByRole("img", { name: "Backdrop made for this trip" });
    expect(sample.querySelector(`pattern[width="120"][height="60"] path[d="${OWN_BACKDROP.paths[0]}"]`)).not.toBeNull();
    expect(container.querySelector("[data-look-swatches]")).toBeTruthy();
    cleanup();
    const plain = card(cs({ look: NEUTRAL_THEME }));
    expect(plain.container.querySelector("[data-look-art]")).toBeNull();
  });
});

describe("approving a suggested look saves it (a routine report: approving alone left the trip's look unchanged)", () => {
  const owner = () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.me = "Alex";
    state.admin = true;
  };
  const press = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: /Use this look and approve/ })));

  it("a whole look: saved as the trip's look first, then the approval is recorded", async () => {
    owner();
    const order: string[] = [];
    net.api.mockImplementation(async (method: string) => void order.push(method));
    state.approve.mockImplementation(async () => void order.push("approve"));
    card(cs({ look: NEUTRAL_THEME }));
    await press();
    expect(net.api).toHaveBeenCalledWith("PUT", "/api/trip/theme", { theme: NEUTRAL_THEME });
    expect(order).toEqual(["PUT", "approve"]);
  });

  it("a gallery look, named by its id: its theme is read from the gallery and saved", async () => {
    owner();
    net.api.mockImplementation(async (method: string) => (method === "GET" ? { looks: [{ id: "harbour-blue", theme: NEUTRAL_THEME }] } : undefined));
    card(cs({ look: "harbour-blue" }));
    await press();
    expect(net.api).toHaveBeenCalledWith("PUT", "/api/trip/theme", { theme: NEUTRAL_THEME });
    expect(state.approve).toHaveBeenCalledTimes(1);
  });

  it("a look that cannot be saved (refused, or no longer in the gallery): said plainly, and no approval is recorded", async () => {
    owner();
    net.api.mockRejectedValue(new net.ApiError("refused", 400));
    card(cs({ look: NEUTRAL_THEME }));
    await press();
    expect(state.approve).not.toHaveBeenCalled();
    expect(net.toastError).toHaveBeenCalledWith(expect.stringContaining("Couldn't set the look"));
    cleanup();
    net.api.mockReset();
    net.api.mockResolvedValue({ looks: [] });
    card(cs({ look: "missing" }));
    await press();
    expect(net.api).not.toHaveBeenCalledWith("PUT", expect.anything(), expect.anything());
    expect(state.approve).not.toHaveBeenCalled();
  });

  it("an approved look keeps its link to the picker for the owner; a declined one does not", () => {
    owner();
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "approve", created_at: "2026-12-05T03:00:00Z" }];
    card(cs({ look: NEUTRAL_THEME }));
    expect(screen.getByRole("link", { name: "Open in the picker" })).toBeTruthy();
    cleanup();
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "changes", created_at: "2026-12-05T03:00:00Z" }];
    card(cs({ look: NEUTRAL_THEME }));
    expect(screen.queryByRole("link", { name: "Open in the picker" })).toBeNull();
  });
});

describe("a suggested trip icon (roadmap 5.13)", () => {
  const ICON = "0123456789ab";
  it("shows everyone the image with words for it; a traveler gets no button", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ icon: ICON, changes: undefined, affects: [] }));
    const img = screen.getByRole("img", { name: /suggested icon/ });
    expect(img.getAttribute("src")).toBe(`/api/look/icons/${ICON}/192`);
    expect(container.querySelector("[data-icon]")?.textContent).toContain("If a trip owner approves it");
    expect(screen.queryByRole("button", { name: /Use this icon/ })).toBeNull();
  });

  it("the owner's button sets the trip's icon first, then records the approval", async () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.me = "Alex";
    state.admin = true;
    const order: string[] = [];
    net.api.mockImplementation(async () => void order.push("icon"));
    state.approve.mockImplementation(async () => void order.push("approve"));
    card(cs({ icon: ICON }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Use this icon and approve/ }));
    });
    expect(net.api).toHaveBeenCalledWith("PUT", "/api/trip/icon", { id: ICON });
    expect(state.approve).toHaveBeenCalledWith("2026-12-05-01", "approve", undefined, undefined, expect.anything());
    expect(order).toEqual(["icon", "approve"]);
  });

  it("where no assistant runs, an icon is in use once approved: no edit is asked for (roadmap G.9)", async () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.byHand = true;
    state.me = "Alex";
    state.admin = true;
    net.api.mockResolvedValue({});
    card(cs({ icon: ICON, changes: undefined }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Use this icon and approve/ }));
    });
    expect(state.approve.mock.calls[0].at(-1)).toEqual({ toast: "Approved." });
    cleanup();
    state.approvals = [{ changeset_id: "2026-12-05-01", user: "Alex", decision: "approve", created_at: "2026-12-05T03:00:00Z" }];
    const status = (over: Partial<Changeset>) => card(cs(over)).container.querySelector("[data-rule]")?.textContent;
    expect(status({ icon: ICON, changes: undefined })).toBe("Alex approved it.");
    cleanup();
    // A change that is in the plan already has nothing left either.
    expect(status({ accepted_on: "2026-12-06" })).toBe("Alex approved it.");
  });

  it("an icon that is no longer stored: said plainly, and no approval is recorded for it", async () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    state.me = "Alex";
    state.admin = true;
    net.api.mockRejectedValue(new net.ApiError("gone", 404));
    const { container } = card(cs({ icon: ICON }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Use this icon and approve/ }));
    });
    expect(state.approve).not.toHaveBeenCalled();
    expect(net.toastError).toHaveBeenCalledWith(expect.stringContaining("no longer stored"));
    expect(container.querySelector("[data-icon]")?.getAttribute("data-icon")).toBe("gone");
    expect(screen.getByRole("button", { name: /Use this icon and approve/ }).hasAttribute("disabled")).toBe(true);
    // Declining still works: its words are what the next try reads.
    expect(screen.getByRole("button", { name: /Ask for changes/ }).hasAttribute("disabled")).toBe(false);
  });

  it("an image that does not load says the icon is gone", () => {
    clock.now = Date.parse(PUB) + 3_600_000;
    const { container } = card(cs({ icon: ICON }));
    fireEvent.error(screen.getByRole("img", { name: /suggested icon/ }));
    expect(container.querySelector("[data-icon]")?.textContent).toContain("This icon is no longer stored");
    expect(screen.queryByRole("img", { name: /suggested icon/ })).toBeNull();
  });
});

describe("suggestedStart (the Look page opened from a proposal)", () => {
  const gallery = [{ id: "harbour-blue", name: "Harbour blue", look: {} as never, theme: NEUTRAL_THEME, builtIn: true, mine: false }];
  it("starts from a whole theme, or from the gallery look it names; nothing when the gallery has no such look", () => {
    expect(suggestedStart(NEUTRAL_THEME, [], "Suggested look")).toEqual({ key: "suggested", name: "Suggested look", theme: NEUTRAL_THEME });
    expect(suggestedStart("harbour-blue", gallery, "Suggested look")).toMatchObject({ key: "suggested", name: "Suggested look: Harbour blue", theme: NEUTRAL_THEME });
    expect(suggestedStart("missing", gallery, "Suggested look")).toBeUndefined();
    expect(suggestedStart(undefined, gallery, "Suggested look")).toBeUndefined();
  });
});
