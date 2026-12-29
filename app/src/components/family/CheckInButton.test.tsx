// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const people = vi.hoisted(() => ({ value: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value } satisfies PeopleMock));
// 11:00 on the trip's clock.
vi.mock("@/lib/clock", () => ({ useNow: () => Date.parse("2027-02-12T22:00:00Z"), useToday: () => "2027-02-13" }));

import { checkInWrite, deleteCheckInWrite } from "@/lib/people-writes";
import { CheckInButton } from "./CheckInButton";
import { inFarEastZone } from "../../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

const D = "2027-02-13";
const write = vi.fn();
beforeEach(() => {
  write.mockReset().mockResolvedValue({ queued: false });
  people.value = { isTraveler: true, me: {}, myName: "Alex", isMe: (_id?: string, name?: string) => name === "Alex", write, state: { checkins: [] } };
});
afterEach(cleanup);

describe("Tell family where you are", () => {
  it("is one quiet row; at the stop happening now it checks in there, with an optional note for family", () => {
    render(<CheckInButton date={D} stop={{ key: `${D}~n1`, name: "Temple", time: "10:45", now: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Tell family where you are" }));
    expect(screen.queryByText(/now\?$/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Note for family (optional)"), { target: { value: "Huge!" } });
    fireEvent.click(screen.getByRole("button", { name: "At Temple" }));
    expect(write).toHaveBeenCalledWith(checkInWrite, expect.objectContaining({ date: D, stop_key: `${D}~n1`, note: "Huge!" }), expect.anything());
  });

  it("asks \"At X now?\" when the stop's time is more than an hour away, and can check in somewhere else", () => {
    render(<CheckInButton date={D} stop={{ key: `${D}~n2`, name: "Lunch", time: "13:00" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Tell family where you are" }));
    expect(screen.getByText("At Lunch now?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes, at Lunch" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Somewhere else" }));
    expect(write).toHaveBeenCalledWith(checkInWrite, expect.objectContaining({ stop_key: null }), expect.anything());
  });

  it("once checked in, says when for the rest of the day, with Undo", () => {
    people.value = { ...people.value, state: { checkins: [{ id: "ci_1", date: D, stop_key: null, user: "Alex", at: "2027-02-12T22:00:00Z", note: null, travelers: ["Alex"] }] } };
    render(<CheckInButton date={D} />);
    expect(screen.getByText("Checked in 11:00")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo the check-in" }));
    expect(write).toHaveBeenCalledWith(deleteCheckInWrite, { id: "ci_1" }, expect.anything());
  });

  it("is nothing for family or a preview", () => {
    people.value = { ...people.value, isTraveler: false };
    const { container } = render(<CheckInButton date={D} />);
    expect(container).toBeEmptyDOMElement();
  });
});
