// @vitest-environment jsdom
/**
 * The `clear-pages` switch: a page opens on its content, with what it is for behind a "?", and a list row says when to act once.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFixtureSettings } from "@/test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const h = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), useOptionalPeople: () => ({ viewer: { switches: { "clear-pages": h.on } } }) as unknown as PeopleData } satisfies PeopleMock));

import { onTheRoad, type LeftRow } from "@/lib/before-trip";
import { roadDate, roadWords, shortWords } from "@/lib/left-words";
import { PageHeader } from "./PageHeader";

installFixtureSettings();
afterEach(() => {
  cleanup();
  h.on = true;
});
const header = () =>
  render(
    <MemoryRouter>
      <PageHeader title="Food" lede="Two need an answer." about="Where and what we eat." />
    </MemoryRouter>,
  );

describe("clear-pages", () => {
  it("puts what a page is for behind a labelled ?, and keeps what it has to say today", () => {
    header();
    expect(screen.getByText("Two need an answer.")).toBeTruthy();
    expect(screen.queryByText("Where and what we eat.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About this page" }));
    expect(screen.getByText("Where and what we eat.")).toBeTruthy();
  });

  it("off, the page has no ? and reads as before", () => {
    h.on = false;
    render(
      <MemoryRouter>
        <PageHeader title="Food" about="Where and what we eat." />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "About this page" })).toBeNull();
    expect(screen.getByText("Where and what we eat.")).toBeTruthy();
  });

  it("a row to act on says the date alone, a late one how late, and any other its state with its date", () => {
    expect(shortWords({ state: "toBook", words: "To book", when: "Book by Wed 20 Jan" })).toEqual({ state: "toBook", words: "Book by Wed 20 Jan" });
    expect(shortWords({ state: "toBook", words: "To book", when: undefined })).toEqual({ state: "toBook", words: "To book", when: undefined });
    expect(shortWords({ state: "late", words: "3 days late", when: "Book by Wed 20 Jan" })).toEqual({ state: "late", words: "3 days late" });
    expect(shortWords({ state: "booked", words: "Booked", when: "Tue 9 Feb" })).toEqual({ state: "booked", words: "Booked", when: "Tue 9 Feb" });
  });
});

describe("what is left once the trip has started", () => {
  const row = (r: Partial<LeftRow>): LeftRow => ({ key: r.id ?? "x", kind: "booking", id: "x", title: "X", act: "none", late: 0, who: { kind: "nobody" }, action: "booked", href: "/", ...r });
  const START = "2027-02-09";
  const TODAY = "2027-02-12";
  const tour = row({ id: "tour", act: "bookBy", date: "2027-01-08", late: 35, forDate: { what: "day", date: "2027-02-13" } });

  it("splits what can still be done from what was for before we left, or for a day that has gone", () => {
    const rows = [
      tour,
      row({ id: "dinner-gone", act: "bookBefore", date: "2027-02-10", late: 2 }),
      row({ id: "visa", kind: "task", act: "due", date: "2026-12-11", late: 63 }),
      row({ id: "someday", kind: "task" }),
      row({ id: "postcards", kind: "task", act: "due", date: "2027-02-15" }),
      row({ id: "hotel-bill", kind: "payment", act: "payAt", date: "2027-02-11", late: 1 }),
    ];
    const { ahead, before } = onTheRoad(rows, START, TODAY);
    expect(ahead.map((r) => r.id)).toEqual(["tour", "postcards", "hotel-bill"]);
    expect(before.map((r) => r.id)).toEqual(["dinner-gone", "visa", "someday"]);
  });

  it("a booking that opens later still says when, then the day it is for", () => {
    const later = row({ act: "opens", date: "2027-02-14", forDate: { what: "travel", date: "2027-02-16" } });
    expect(roadWords(later)).toEqual({ state: "toBook", words: "Not booked yet", when: "Opens Sun 14 Feb", forWhat: "Travel Tue 16 Feb" });
    expect(roadDate(later)).toBe("Opens Sun 14 Feb");
    // Open already: what is left to say is the day it is for.
    expect(roadDate(row({ act: "openNow", forDate: { what: "travel", date: "2027-02-16" } }))).toBe("Travel Tue 16 Feb");
    expect(roadDate(tour)).toBe("On Sat 13 Feb");
  });

  it("no row says how late it is or a book-by date that has gone: it says what is open and for when", () => {
    expect(roadWords(tour)).toEqual({ state: "toBook", words: "Not booked yet", forWhat: "On Sat 13 Feb" });
    expect(roadWords(row({ kind: "task", act: "due", date: "2026-12-11", late: 63 }))).toEqual({ state: "toDo", words: "To do" });
    expect(roadWords(row({ kind: "payment", act: "payAt", date: "2027-02-11", late: 1, amount: { value: 90, currency: "EUR" } })).when).toBeUndefined();
  });
});
