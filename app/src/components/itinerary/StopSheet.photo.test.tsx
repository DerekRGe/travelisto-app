// @vitest-environment jsdom
/** A stop's sheet with the photo's own dialog open on top (components/PlacePhoto.tsx): the arrows belong to that dialog, not to the sheet under it. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Photo } from "@/lib/images";

const s = vi.hoisted(() => ({ people: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => s.people, usePeople: () => s.people } satisfies PeopleMock));

import { StopSheet, type StopView } from "./Timeline";
import { installFixtureSettings } from "../../test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const PHOTO: Photo = { file: "0123456789ab", credit: "Photo: Example Guide", source_url: "https://guide.example.test/walk", thumb: "/t.webp", medium: "/m.webp", full: "/f.webp" };

beforeEach(() => {
  installFixtureSettings();
  s.people = { isTraveler: true, isFamily: false, readOnly: false, myName: "Alex", stopEdits: [], commentsFor: () => [], bookingsFor: () => [], state: { checkins: [] }, me: {}, write: vi.fn(), setStopOutcome: vi.fn() };
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("a stop's sheet under the photo's dialog", () => {
  it("steps with the arrows only while the photo's dialog is closed", () => {
    const views: StopView[] = [
      { key: "2027-02-09~walk", stop: { time: "09:00", title: "Belém riverside walk" }, name: "Belém riverside walk", photo: PHOTO } as StopView,
      { key: "2027-02-09~museum", stop: { time: "11:00", title: "Museum" }, name: "Museum" } as StopView,
    ];
    const onIndex = vi.fn();
    render(
      <MemoryRouter>
        <StopSheet views={views} index={0} onIndex={onIndex} date="2027-02-09" today="2026-12-25" />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Photo of Belém riverside walk: credit and options" }));
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onIndex).not.toHaveBeenCalled();
    // Closed again (its Close is the last one: the photo's dialog is on top), the arrows step through the stops.
    fireEvent.click(screen.getAllByRole("button", { name: "Close", hidden: true }).at(-1)!);
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onIndex).toHaveBeenCalledWith(1);
  });
});
