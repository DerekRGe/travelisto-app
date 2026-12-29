// @vitest-environment jsdom
/** F20: closing the viewer puts focus back on the photo that opened it. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JournalPost } from "@/shared/api";
import { JournalPostCard } from "./JournalPostCard";
import { tripSettings } from "@/shared/trip-settings";
import { inFarEastZone } from "../../test/trip-settings";
import { expectSentenceCase } from "@/test/sentence-case";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

inFarEastZone();

const m = vi.hoisted(() => ({ viewer: null as null | { name: string; email: string } }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ isFamily: true, viewer: m.viewer } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/components/journal/AddPhotos", () => ({ AddYourPhotos: () => <button type="button">Add your photos</button> }));
vi.mock("@/components/Avatar", () => ({ Avatar: () => null }));
vi.mock("@/lib/images", () => ({ useImage: () => undefined }));
vi.mock("@/lib/journal-labels", () => ({ useItemLabel: () => (x: { name: string }) => x.name }));

beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  m.viewer = null;
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const post: JournalPost = { id: "p", author: "Blair", trip_date: "2027-02-09", kind: null, items: [], item: null, body: "Duck", travelers_only: false, created_at: "2027-02-09T01:00:00Z", mine: false, photos: ["a"], captions: { a: "Duck on a plate" } };

it("returns focus to the photo when the viewer closes", async () => {
  render(<MemoryRouter><JournalPostCard post={post} /></MemoryRouter>);
  const open = screen.getByRole("button", { name: /View full size: Duck on a plate/ });
  open.focus();
  fireEvent.click(open);
  fireEvent.click(screen.getByRole("button", { hidden: true, name: "Close" }));
  (document.activeElement as HTMLElement).blur(); // focus left the page while the viewer was up
  await waitFor(() => expect(document.activeElement).toBe(open));
});

it("links every item a post is about; on one of them, the others show as Also about (family open the day at that stop)", () => {
  const items = [
    { id: "tk-cruise", kind: "restaurant" as const, name: "Duck" },
    { id: "tk-museum", kind: "experience" as const, name: "Museum" },
  ];
  const both = { ...post, photos: [], captions: undefined, items, item: items[0] };
  const { rerender } = render(<MemoryRouter><JournalPostCard post={both} /></MemoryRouter>);
  expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/itinerary/2027-02-09#stop-tk-cruise", "/itinerary/2027-02-09#stop-tk-museum"]);
  expect(screen.queryByText("Also about")).toBeNull();
  rerender(<MemoryRouter><JournalPostCard post={both} onItem="tk-cruise" /></MemoryRouter>);
  // Sentence case in the heading style (a paragraph: a post has no heading levels of its own).
  const also = screen.getByText("Also about");
  expect(also.className).toContain("subhead");
  expectSentenceCase(also);
  expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["Museum"]);
});

it("one meta line says which day it's about and when it was posted; both clocks are a tap away", () => {
  const late = { ...post, photos: [], captions: undefined, trip_date: "2027-02-12", created_at: "2027-02-19T14:35:00Z" };
  render(<MemoryRouter><JournalPostCard post={late} showDay /></MemoryRouter>);
  const meta = screen.getByRole("button", { name: /About Fri 12 Feb · posted Sat 20 Feb/ });
  expect(screen.queryByText(new RegExp(`in ${tripSettings().country}`))).toBeNull();
  fireEvent.click(meta);
  expect(meta.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText(new RegExp(`in ${tripSettings().country}`))).toBeTruthy();
});

it("the reply box stays closed until Reply is tapped; Add your photos sits in the reactions row", () => {
  m.viewer = { name: "Rosa", email: "rosa@example.com" };
  const withReply = { ...post, photos: [], captions: undefined, replies: [{ id: "r1", author: "Casey", body: "Wow", created_at: "2027-02-09T02:00:00Z", lang: "en" }] } as unknown as JournalPost;
  render(<MemoryRouter><JournalPostCard post={withReply} /></MemoryRouter>);
  expect(screen.getByText("Wow")).toBeTruthy();
  expect(screen.queryByLabelText("Write a reply")).toBeNull();
  const row = screen.getByRole("group", { name: "Reactions" }).parentElement!;
  expect(row.textContent).toContain("Add your photos");
  fireEvent.click(screen.getByRole("button", { name: "Reply to Blair" }));
  expect(screen.getByLabelText("Write a reply")).toBeTruthy();
});
