// @vitest-environment jsdom
/** C3: a ballot shows its close date and result (the ballot view). Reacting is VoteButtons, in the item's sheet. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Ballot } from "@/lib/ballots";
import { BallotHeader, ballotHref, ballotResult } from "./Ballot";
import { tripSettings } from "@/shared/trip-settings";
import { inFarEastZone } from "../../test/trip-settings";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({ me: { name: "Blair" }, isFamily: false, readOnly: false, votesFor: () => [], myVote: () => 0, vote: vi.fn() } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/read-only", () => ({ explainReadOnly: () => {} }));
vi.mock("@/lib/clock", () => ({ useNow: () => Date.parse("2027-02-03T04:00:00Z") }));
vi.mock("@/lib/items", () => ({ useCities: () => [], cityName: () => ({ en: "Lisbon" }) } satisfies ItemsMock));
afterEach(cleanup);

const opt = (id: string, firstChoices = 0) => ({ item: { id, kind: "hotel" as const, name_en: id, href: "", item: { reason: "near the station" } as never }, firstChoices, yes: 0, no: 0, score: firstChoices * 2 });
const ballot = (over: Partial<Ballot> = {}): Ballot => ({ id: "hotel:lisbon", kind: "hotel", city: "lisbon", title: "Hotel in Lisbon", explicit: false, options: [opt("Hotel A", 2), opt("Hotel B")], closes: "2027-02-11", open: true, href: "/hotels", ...over });

it("reads the result in plain words", () => {
  expect(ballotResult(ballot({ leader: opt("Hotel A", 2) }))).toBe("Leading: Hotel A — 2 top picks");
  expect(ballotResult(ballot({ tie: [opt("Hotel A"), opt("Hotel B")] }))).toBe("Tied: Hotel A and Hotel B");
  expect(ballotResult(ballot())).toBe("No reactions yet");
  expect(ballotResult(ballot({ open: false, decided: opt("Hotel A").item }))).toBe("Decided: Hotel A because near the station");
  expect(ballotResult(ballot({ open: false, leader: opt("Hotel A", 1) }))).toBe("Closed: Hotel A was the favourite");
});

it("links to the ballot view, keeping the page's own filters", () => {
  expect(ballotHref({ id: "restaurant:sintra", href: "/food?lane=options" })).toBe("/food?lane=options&ballot=restaurant%3Asintra");
});

it("the ballot view's header asks the question, says when it closes (trip day end) and the result, with Show all", () => {
  const onShowAll = vi.fn();
  render(<BallotHeader ballot={ballot({ leader: opt("Hotel A", 2) })} onShowAll={onShowAll} />);
  expect(screen.getByRole("heading", { name: "Which hotel in Lisbon?" })).toBeTruthy();
  expect(screen.getByText(new RegExp(`Closes at the end of Thu 11 Feb \\(${tripSettings().country} time\\) · 2 options`))).toBeTruthy();
  expect(screen.getByText("Leading: Hotel A — 2 top picks")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  expect(onShowAll).toHaveBeenCalled();
});
