// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentBundle } from "@/shared/schema";

const navigate = vi.fn();
let family = true;
let owner = false;
vi.mock("react-router", () => ({ useNavigate: () => navigate }));
const data = {
  destinations: [{ id: "dest-lisbon", name_en: "Lisbon", status: "chosen", order: 1, lat: 39.9, lng: 116.4 }],
  hotels: [{ id: "h", name_en: "Harbour Lodge", city: "lisbon", status: "chosen", check_in: "2026-11-09", check_out: "2026-11-10" }],
  restaurants: [{ id: "r-duck", name_en: "Quanjude Duck", city: "lisbon", status: "chosen" }],
  shopping: [],
  experiences: [],
  transport: [],
  places: [],
  pages: [],
  images: {},
  days: [{ date: "2026-11-09", city: "lisbon", title: "Food day", overnight: "h", stops: [{ title: "Duck", ref: "r-duck" }] }],
} as unknown as ContentBundle;
vi.mock("@/lib/content", () => ({ useContent: () => ({ data, status: "ready", reload: vi.fn() } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => ({ isFamily: family, isTraveler: !family, myId: family ? "acc-mum" : "acc-alex", me: family ? null : { admin: owner }, viewer: { role: family ? "family" : "traveler" } } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/trip", () => ({ useToday: () => "2026-11-03", useTripDays: () => [{ date: "2026-11-07", n: 0 }, { date: "2026-11-09", n: 2, city: "lisbon", title: "Food day" }] }));
vi.mock("@/components/Dialog", () => ({ useBackClose: () => {} }));
let mode = "planning";
vi.mock("@/lib/phase", () => ({ usePhase: () => ({ mode, end: "2026-11-21" }) }));

import { openSearch, SearchPalette } from "./SearchPalette";
import { resetDocuments } from "@/lib/documents";
import type { TripDocument } from "@/shared/trip-documents";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

/** The trip's documents as the Worker lists them to a traveler (a follower is never sent the request). */
const DOCS: TripDocument[] = [
  {
    id: "doc-1",
    languages: [
      { lang: "en", title: "Packing guide", file: { contentType: "application/pdf", size: 1000, version: 1, updatedAt: "2026-11-01T00:00:00.000Z", url: "/x" } },
      { lang: "es-MX", title: "Guía de equipaje", file: null },
    ],
    audience: { kind: "travelers" },
    topic: "packing",
    position: 0,
    addedBy: "acc-alex",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  },
];
const asked: string[] = [];
beforeEach(() => {
  resetDocuments();
  asked.length = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(String(url));
    return String(url) === "/api/trip/documents" ? Response.json({ documents: DOCS }) : new Response("{}", { status: 404 });
  });
  return () => vi.unstubAllGlobals();
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  HTMLElement.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  navigate.mockClear();
  family = true;
  owner = false;
  mode = "planning";
});

// CI's runner can take over a second to render the palette under load; the default 1 s wait failed once.
const WAIT = { timeout: 5000 };
// The test limit must be longer than WAIT. When both were 5 s, a slow run on GitHub ended as "test timed out" with no
// detail; now a missing element fails first, and prints the page it was looking in.
vi.setConfig({ testTimeout: 15_000 });
const open = async () => {
  render(<SearchPalette />);
  openSearch();
  const box = await screen.findByRole("combobox", { hidden: true }, WAIT);
  // The dialog clears the query in an effect just after it opens. On a slow machine the box could be found before
  // that effect ran, and a query typed in between was wiped (the failure seen on GitHub: the box was empty). Let it run.
  await act(async () => {});
  return box;
};

describe("SearchPalette links for family", () => {
  it("suggests only days in the family plan, and cities that open the itinerary", async () => {
    await open();
    fireEvent.click(await screen.findByText("Lisbon", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/itinerary#lisbon");
  });

  it("empty query: the next day is one the family plan has", async () => {
    await open();
    fireEvent.click(await screen.findByText("Food day", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/itinerary/2026-11-09");
  });

  it("a typed search opens the stop", async () => {
    fireEvent.change(await open(), { target: { value: "quanjude" } });
    fireEvent.click(await screen.findByText("Quanjude Duck", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/itinerary/2026-11-09#stop-r-duck");
  });

  it("travelers still go to the feature page", async () => {
    family = false;
    fireEvent.change(await open(), { target: { value: "quanjude" } });
    fireEvent.click(await screen.findByText("Quanjude Duck", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/food#r-duck");
  });
});

describe("SearchPalette suggestions by phase", () => {
  it("on the trip, travelers get Spend, Bookings and Map under Go to", async () => {
    family = false;
    mode = "trip";
    await open();
    const spend = await screen.findByText("Spend", {}, WAIT);
    expect(screen.getByText("Go to")).toBeInTheDocument();
    fireEvent.click(spend);
    expect(navigate).toHaveBeenCalledWith("/spend");
  });

  it("family never get a travelers-only page, and after the trip no day is suggested", async () => {
    mode = "after";
    await open();
    await screen.findByText("Journal", {}, WAIT);
    expect(screen.queryByText("Spend")).toBeNull();
    expect(screen.queryByText("Food day")).toBeNull();
  });
});

describe("SearchPalette offers a page only to someone who can open it (app/nav.ts canOpen)", () => {
  const pages = () => screen.queryAllByRole("option", { hidden: true }).map((o) => o.querySelector("[title]")?.textContent);

  it("a follower searching for hotels is not offered the travelers' Hotels page, and still finds the stay by name on its day (F7)", async () => {
    const box = await open();
    fireEvent.change(box, { target: { value: "hotels" } });
    await act(async () => {});
    expect(pages()).not.toContain("Hotels");
    fireEvent.change(box, { target: { value: "harbour lodge" } });
    fireEvent.click(await screen.findByText("Harbour Lodge", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/itinerary/2026-11-09");
  });

  it("a follower is offered no hub, no Bookings and no This trip; Settings and its own places are theirs", async () => {
    const box = await open();
    for (const q of ["explore", "bookings", "this trip", "trip look", "prepare"]) {
      fireEvent.change(box, { target: { value: q } });
      await act(async () => {});
      for (const name of ["Explore", "Bookings", "This trip", "Trip look", "Prepare", "Trip"]) expect(pages(), `${q}: ${name}`).not.toContain(name);
    }
    fireEvent.change(box, { target: { value: "display" } });
    fireEvent.click(await screen.findByText("Display & language", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/settings/display");
  });

  it("a traveler finds Hotels, and is not offered the owners' Trip look (F8); an owner is", async () => {
    family = false;
    const box = await open();
    fireEvent.change(box, { target: { value: "hotels" } });
    fireEvent.click(await screen.findByText("Hotels", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/hotels");
  });
  it("Trip look: an owner's result only", async () => {
    family = false;
    const box = await open();
    fireEvent.change(box, { target: { value: "trip" } });
    await screen.findByText("Trip profile", {}, WAIT);
    expect(pages()).toEqual(expect.arrayContaining(["Trip", "This trip", "Trip profile"]));
    expect(pages()).not.toContain("Trip look");
    // People, History and the profile stay a traveler's to open.
    fireEvent.change(box, { target: { value: "people" } });
    expect(await screen.findByText("People", {}, WAIT)).toBeInTheDocument();
  });
  it("Trip look: offered to an owner", async () => {
    family = false;
    owner = true;
    fireEvent.change(await open(), { target: { value: "trip look" } });
    fireEvent.click(await screen.findByText("Trip look", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/look");
  });
});

describe("SearchPalette: trip documents (roadmap F.7)", () => {
  it("a traveler finds a document by its title in either language, shown in theirs and called a Document, and it opens the reader", async () => {
    family = false;
    const box = await open();
    fireEvent.change(box, { target: { value: "guia de equipaje" } });
    const hit = await screen.findByText("Packing guide", {}, WAIT);
    expect(hit.closest("[role=option]")).toHaveTextContent("Document");
    fireEvent.change(box, { target: { value: "packing" } });
    fireEvent.click(await screen.findByText("Packing guide", {}, WAIT));
    expect(navigate).toHaveBeenCalledWith("/documents/doc-1");
  });

  it("a follower never finds one, and the list is never asked for", async () => {
    const box = await open();
    fireEvent.change(box, { target: { value: "packing" } });
    await screen.findByText(/Nothing matches/, {}, WAIT);
    expect(screen.queryByText("Packing guide")).toBeNull();
    expect(asked).not.toContain("/api/trip/documents");
  });
});
