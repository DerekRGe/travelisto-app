// @vitest-environment jsdom
/**
 * The `clear-pages` switch: a page opens on its content, with what it is for behind a "?", and a list row says when to act once.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFixtureSettings } from "@/test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const h = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), useOptionalPeople: () => ({ viewer: { switches: { "clear-pages": h.on } } }) as unknown as PeopleData } satisfies PeopleMock));

import { shortWords } from "@/lib/left-words";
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
    const { container } = header();
    expect(screen.getByRole("button", { name: "About this page" })).toBeTruthy();
    expect(screen.getByText("Two need an answer.")).toBeTruthy();
    expect(container.querySelector("header > p, header > div + *")?.textContent).not.toContain("Where and what we eat.");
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
