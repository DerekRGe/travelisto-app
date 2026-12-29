// @vitest-environment jsdom
/**
 * The one reaction control (VoteButtons, in an item's sheet) and the card's tally (VoteTally): small toggles with
 * counts and your own reaction filled; the card shows only the result, nothing when nobody has reacted.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoteButtons, VoteTally } from "./VoteButtons";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const who = vi.hoisted(() => ({ isFamily: false, votes: [] as { target_id: string; user: string; value: 2 | 1 | -1 }[], vote: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/read-only", () => ({ explainReadOnly: () => {} }));
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({
    readOnly: false,
    vote: who.vote,
    me: { name: "Alex" },
    isFamily: who.isFamily,
    votesFor: (id: string) => who.votes.filter((v) => v.target_id === id),
    myVote: (id: string) => who.votes.find((v) => v.target_id === id && v.user === "Alex")?.value ?? 0,
  } satisfies PeopleData),
} satisfies PeopleMock));
afterEach(() => {
  cleanup();
  Object.assign(who, { isFamily: false, votes: [] });
  who.vote.mockClear();
});

describe("VoteTally", () => {
  it("renders nothing (no row, no space) when nobody has reacted", () => {
    const { container } = render(<VoteTally targetId="x" />);
    expect(container.innerHTML).toBe("");
  });

  it("shows ★2 👍1 👎1 with my reaction distinguishable and read out", () => {
    who.votes = [
      { target_id: "x", user: "Alex", value: 2 },
      { target_id: "x", user: "Blair", value: 2 },
      { target_id: "x", user: "Casey", value: 1 },
      { target_id: "y", user: "Casey", value: -1 },
      { target_id: "x", user: "Ebbie", value: -1 },
    ];
    const { container } = render(<VoteTally targetId="x" />);
    const tally = screen.getByRole("img");
    expect(tally.getAttribute("aria-label")).toBe("Top pick: Alex (you), Blair; Yes: Casey; No: Ebbie");
    const parts = [...container.querySelectorAll("[data-vote-tally] > span")];
    expect(parts.map((p) => p.textContent)).toEqual(["2", "1", "1"]);
    expect(parts.map((p) => p.hasAttribute("data-mine"))).toEqual([true, false, false]);
    // Mine is the filled icon; the others are outlines.
    expect(parts[0].querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    expect(parts[1].querySelector("svg")?.getAttribute("fill")).toBe("none");
  });

  it("shows a family reader nothing", () => {
    who.isFamily = true;
    who.votes = [{ target_id: "x", user: "Blair", value: 2 }];
    const { container } = render(<VoteTally targetId="x" />);
    expect(container.innerHTML).toBe("");
  });
});

describe("VoteButtons", () => {
  it("is three small icon toggles named Top pick / Yes / No, with no words, heading or hint around them", () => {
    const { container } = render(<VoteButtons targetId="x" itemName="Riverside Market" />);
    expect(screen.getByRole("group", { name: "Reactions to Riverside Market" })).toBeTruthy();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Top pick: Riverside Market", "Yes: Riverside Market", "No: Riverside Market"]);
    for (const b of buttons) {
      expect(b.getAttribute("aria-pressed")).toBe("false");
      expect(b.className).toContain("h-8"); // visibly small…
      expect(b.className).toContain("hit"); // …with a 44px touch area
      expect(b.textContent).toBe(""); // no counts without reactions, no words
    }
    expect(container.textContent).toBe("");
  });

  it("shows counts, who reacted in the tooltip, and my reaction pressed and filled", () => {
    who.votes = [
      { target_id: "x", user: "Alex", value: 2 },
      { target_id: "x", user: "Blair", value: 2 },
      { target_id: "x", user: "Casey", value: -1 },
    ];
    render(<VoteButtons targetId="x" itemName="R" />);
    const [star, yes, no] = screen.getAllByRole("button");
    // The count, then who: initials overlapping, visible without hover (decorative: the name says it).
    expect([star.textContent, yes.textContent, no.textContent]).toEqual(["2AB", "", "1C"]);
    expect(star.querySelectorAll("[aria-hidden] > span[aria-hidden]")).toHaveLength(2);
    expect(star.getAttribute("title")).toBe("Top pick: Alex, Blair");
    expect(star.getAttribute("aria-label")).toBe("Top pick: R (Alex, Blair)");
    expect(star.getAttribute("aria-pressed")).toBe("true");
    expect(star.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    expect(no.querySelector("svg")?.getAttribute("fill")).toBe("none");
  });

  it("one tap reacts; tapping my reaction again clears it", () => {
    who.votes = [{ target_id: "x", user: "Alex", value: 1 }];
    render(<VoteButtons targetId="x" itemName="R" />);
    fireEvent.click(screen.getByRole("button", { name: "Yes: R (Alex)" }));
    expect(who.vote).toHaveBeenLastCalledWith("x", 0, expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Top pick: R" }));
    expect(who.vote).toHaveBeenLastCalledWith("x", 2, expect.anything());
  });

  it("shows a family reader nothing", () => {
    who.isFamily = true;
    const { container } = render(<VoteButtons targetId="x" itemName="R" />);
    expect(container.innerHTML).toBe("");
  });
});
