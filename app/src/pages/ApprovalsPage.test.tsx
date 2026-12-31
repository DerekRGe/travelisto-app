// @vitest-environment jsdom
/**
 * D.7: Approvals. It says in one sentence what approving does (the same string Edit plan shows), speaks to the owner as "you" and names the
 * assistant, and lists the group's rule one sentence at a time, with the older-proposal rule only while an older proposal is on the page.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import type { Changeset } from "@/shared/schema";
import { installFixtureSettings } from "@/test/trip-settings";

const state = vi.hoisted(() => ({ admin: true, byHand: false, changesets: [] as ContentData["changesets"], legacy: false }));

vi.mock("@/lib/people", () => ({
  useOptionalPeople: () => ({ state: { triage: { enabled: false, running: false, by_hand: state.byHand } } } as PeopleData),
  usePeople: () => ({
    me: { name: "Alex", admin: state.admin },
    viewer: { admin: state.admin },
    isMe: () => false,
    travelers: ["Alex", "Blair", "Casey"],
    readOnly: false,
    state: { backlog: [], proposals: [], people: {}, triage: { enabled: false, running: false, by_hand: state.byHand } },
    approvalsFor: () => [],
    commentsFor: () => [],
  } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { changesets: state.changesets }, status: "ready", reload: () => {} } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/trip", () => ({
  changesetState: () => ({ approvals: [], approved: [], changes: [], accepted: false, awaitingMe: false, picks: undefined, split: false, rule: { closed: false, ownerDecides: false, legacy: state.legacy } }),
}));
vi.mock("@/lib/group-rules", () => ({ useGroupRules: () => ({ proposal_rule: "majority", stop_edits: "any" }), byRule: () => "" }));
vi.mock("@/components/FeatureScaffold", () => ({ FeatureScaffold: ({ children, lede, about }: { children: React.ReactNode; lede?: string; about?: string }) => <div>{lede && <p data-lede>{lede}</p>}<p data-about>{about}</p>{children}</div> }));
vi.mock("@/components/NotifyPrompt", () => ({ NotifyPrompt: () => null }));
vi.mock("@/components/collab/ApprovalCard", () => ({ ApprovalCard: () => <div data-card />, proposalOutcome: () => null }));
vi.mock("@/components/collab/OwnerReviewCard", () => ({ OwnerReviewCard: () => <div data-card /> }));

import ApprovalsPage from "./ApprovalsPage";
import type { ContentData, ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

afterEach(() => {
  cleanup();
  state.admin = true;
  state.byHand = false;
  state.changesets = [];
  state.legacy = false;
});
installFixtureSettings();

const one = { id: "2026-12-05-01", date: "2026-12-05", title: "A change", backlog_ids: [], affects: [], html: "" } as Changeset;
/** jsdom does not toggle a <details> on a click: open it the way the browser does, and tell React. */
const openHow = () => {
  const details = screen.getByText("How it works").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const page = () => render(<MemoryRouter><ApprovalsPage /></MemoryRouter>);

describe("Approvals", () => {
  it("says what approving does in the words Edit plan uses", () => {
    state.changesets = [one];
    const { container } = page();
    expect(container.textContent).toContain(t.collab.reachesPlan("Robotita"));
    expect(container.textContent).toContain("Approving records your answer; the plan does not change yet.");
  });

  it("has one short lede, not an arrow chain", () => {
    state.changesets = [one];
    const { container } = page();
    expect(container.querySelector("[data-lede]")?.textContent).toBe("You're all caught up. Waiting on the others.");
    cleanup();
    state.changesets = [];
    const empty = page().container;
    // Nothing to say today: only what the page is for, which PageHeader puts behind its "?" (or prints, with `clear-pages` off).
    expect(empty.querySelector("[data-lede]")).toBeNull();
    expect(empty.querySelector("[data-about]")?.textContent).toBe("Proposals to change the plan, for the group to answer.");
  });

  it("an empty page names the assistant, to the owner as you and to a traveler as us", () => {
    const owner = page();
    expect(owner.container.textContent).toContain("Robotita turns ideas into proposals. It makes small changes itself and sends big ones here for you to decide.");
    expect(owner.container.textContent).not.toContain("the trip owner has worked");
    cleanup();
    state.admin = false;
    expect(page().container.textContent).toContain("Robotita turns ideas into proposals, and they show up here for all of us to answer.");
  });

  it("where no assistant runs, the owner and the group are told who changes the plan (roadmap G.9)", () => {
    state.byHand = true;
    const owner = page();
    expect(owner.container.textContent).toContain("Read the group's ideas on Ideas, and change the plan yourself in Edit plan.");
    expect(owner.container.textContent).toContain("Talk it overEveryone can react and comment there. A trip owner decides what goes further.");
    expect(owner.container.textContent).not.toContain("Robotita");
    cleanup();
    state.admin = false;
    const traveler = page().container.textContent;
    expect(traveler).toContain("A trip owner reads the group's ideas and changes the plan.");
    expect(traveler).not.toContain("Robotita");
  });

  it("How it works lists the group's rule a sentence at a time, and the older-proposal rule only when one is here", () => {
    state.changesets = [one];
    const { container } = page();
    openHow();
    const items = () => [...container.querySelectorAll("ol li ul li")].map((li) => li.textContent);
    expect(items()).toHaveLength(3);
    expect(items()[0]).toContain("It passes when everyone approves");
    expect(items()[1]).toBe("If nobody has answered by then, it waits.");
    expect(items().join(" ")).not.toContain("Older proposals");
    cleanup();
    state.legacy = true;
    const older = page();
    openHow();
    expect([...older.container.querySelectorAll("ol li ul li")].map((li) => li.textContent).at(-1)).toBe("Older proposals, from before this rule, still need everyone.");
  });
});
