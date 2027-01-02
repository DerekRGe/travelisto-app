// @vitest-environment jsdom
/** The owner's list of stops with no photo (issue 43): only where no assistant runs, only stops that show a photo, each once. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentBundle, Day } from "@/shared/schema";
import type { ContentData, ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

type Stop = Day["stops"][number];
const people = vi.hoisted(() => ({ value: {} as PeopleData }));
const data = vi.hoisted(() => ({
  generatedAt: "2027-02-10T00:00:00Z",
  destinations: [],
  hotels: [{ id: "h-inn", name_en: "Airport Inn", city: "sintra", status: "chosen" }],
  restaurants: [{ id: "r-grill", name_en: "The Grill", city: "sintra", status: "chosen" }, { id: "r-other", name_en: "On no day", city: "sintra", status: "shortlisted" }],
  shopping: [],
  experiences: [{ id: "x-tower", name_en: "The Tower", city: "sintra", kind: "sight", status: "chosen" }, { id: "x-pier", name_en: "The Pier", city: "sintra", kind: "sight", status: "chosen" }],
  transport: [],
  places: [{ id: "p-square", name_en: "The Square", city: "sintra", kind: "sight", lat: 38.8, lng: -9.4 }, { id: "p-station", name_en: "The Station", city: "sintra", kind: "station", lat: 38.8, lng: -9.4 }],
  images: { "x-tower": { file: "0123456789ab" } },
  days: [
    { date: "2027-02-11", city: "sintra", title: "One", stops: [{ title: "The Tower", kind: "sight", ref: "x-tower" }, { title: "Dinner", kind: "meal", ref: "r-grill" }, { title: "Check in", kind: "hotel", ref: "h-inn" }, { title: "A rest" }] },
    { date: "2027-02-12", city: "sintra", title: "Two", stops: [{ title: "Dinner again", kind: "meal", ref: "r-grill" }, { title: "The Pier", kind: "sight", ref: "x-pier" }, { title: "The Square", kind: "sight", ref: "p-square" }, { title: "Meet", kind: "transport", ref: "p-station" }] },
  ],
} satisfies ContentData));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data, status: "ready", reload: vi.fn() } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ usePeople: () => people.value, useOptionalPeople: () => people.value } satisfies PeopleMock));

import { PlacesWithoutPhoto } from "./PlacesWithoutPhoto";

const as = (o: { admin?: boolean; byHand?: boolean; clear?: boolean } = {}) => {
  people.value = { viewer: { admin: o.admin ?? true, switches: { "clear-pages": o.clear ?? true } }, state: { triage: { by_hand: o.byHand ?? true } } } as unknown as PeopleData;
  return render(<MemoryRouter><PlacesWithoutPhoto /></MemoryRouter>).container;
};
beforeEach(() => {
  people.value = {};
});
afterEach(cleanup);

describe("PlacesWithoutPhoto", () => {
  it("lists the stops that should have a photo and have none, in trip order and once each, each opening its place", () => {
    const box = as();
    expect(box.querySelector("summary")?.textContent).toBe("Places with no photo3");
    expect(screen.queryAllByRole("link")).toHaveLength(0); // closed until asked for
    box.querySelector("details")!.open = true;
    fireEvent(box.querySelector("details")!, new Event("toggle"));
    expect(screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["The Grill", expect.stringMatching(/#r-grill$/)], ["The Pier", expect.stringMatching(/#x-pier$/)], ["The Square", "/itinerary/2027-02-12"]]);
  });

  it("leaves out a stop with a photo of its own, but not another stop at the same place without one", () => {
    const own = "se-potluck0001";
    const pin = { title: "Potluck", kind: "meal", ref: "p-pin" };
    const plan = data as unknown as ContentBundle;
    plan.places.push({ id: "p-pin", name_en: "Potluck", city: "sintra", kind: "other", lat: 38.8, lng: -9.4 } as ContentBundle["places"][number]);
    plan.days[0].stops.push({ ...pin, id: own } as Stop);
    Object.assign(plan.images!, { [own]: { file: "aaaaaaaaaaaa" } });
    const count = () => {
      cleanup();
      return as().querySelector("summary")?.textContent;
    };
    expect(count()).toBe("Places with no photo3");
    plan.days[1].stops.push(pin as Stop);
    expect(count()).toBe("Places with no photo4");
  });

  it("is not there for a traveler, where an assistant looks for photos, or without the switch", () => {
    expect(as({ admin: false }).innerHTML).toBe("");
    expect(as({ byHand: false }).innerHTML).toBe("");
    expect(as({ clear: false }).innerHTML).toBe("");
  });
});
