// @vitest-environment jsdom
/** The Suggest button (2026-12-02): short words on a phone, the whole phrase from 640px, and the whole phrase always its name. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const people = vi.hoisted(() => ({ readOnly: false, byHand: false, addBacklog: vi.fn(async () => ({})) }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ readOnly: people.readOnly, addBacklog: people.addBacklog, state: { backlog: [], triage: { enabled: false, running: false, by_hand: people.byHand } } } satisfies PeopleData) } satisfies PeopleMock));

const said = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: said, error: vi.fn() }) }));

import { fireEvent } from "@testing-library/react";
import { en } from "@/i18n/en";
import { SuggestChangeButton, SuggestChangeDialog } from "./SuggestChange";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

afterEach(cleanup);
const c = en.collab.suggest;
const show = (node: ReactNode) => render(<MemoryRouter>{node}</MemoryRouter>);

describe("SuggestChangeButton", () => {
  it("shows the short word on a phone and the phrase from 640px; its name and tooltip are the phrase", () => {
    show(<SuggestChangeButton scope="trip" targetId="t" itemName="The itinerary" />);
    const button = screen.getByRole("button", { name: c.button });
    expect(button).toHaveAttribute("title", c.button);
    expect(screen.getByText(c.buttonShort)).toHaveClass("sm:hidden");
    expect(screen.getByText(c.button)).toHaveClass("hidden", "sm:inline");
    expect(button).toHaveClass("btn", "btn-secondary", "btn-sm");
  });

  it("phoneIcon (the itinerary's header): the icon alone on a phone, the phrase from 640px, the phrase its name and tooltip", () => {
    show(<SuggestChangeButton scope="trip" targetId="t" itemName="The itinerary" phoneIcon />);
    const button = screen.getByRole("button", { name: c.button });
    expect(button).toHaveAttribute("title", c.button);
    expect(button).toHaveAttribute("data-icon-only", "suggest");
    expect(screen.queryByText(c.buttonShort)).toBeNull();
    expect(screen.getByText(c.button)).toHaveClass("hidden", "sm:inline");
  });

  it("names its target where one is given, with the same short words", () => {
    show(<SuggestChangeButton scope="city" targetId="c" itemName="A city" name="Suggest a change to A city" />);
    const button = screen.getByRole("button", { name: "Suggest a change to A city" });
    expect(button).toHaveTextContent(c.buttonShort);
  });

  it("a different action's label is shown as it is, at every width", () => {
    show(<SuggestChangeButton quiet scope="day" targetId="d" itemName="A day" label="Swap or change" />);
    const button = screen.getByRole("button", { name: "Swap or change" });
    expect(button).not.toHaveAttribute("title");
    expect(button).toHaveClass("btn-ghost");
  });

  it("the short word is shorter than the phrase in every language", async () => {
    const { esMX } = await import("@/i18n/es-MX");
    for (const lang of [en, esMX]) expect(lang.collab.suggest.buttonShort.length).toBeLessThan(lang.collab.suggest.button.length);
  });
});

describe("SuggestChangeDialog", () => {
  // jsdom has no <dialog> methods (the same stand-ins as Dialog.test.tsx).
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    people.readOnly = false;
    people.addBacklog.mockClear();
  });
  const dialog = () => <SuggestChangeDialog open onClose={() => {}} scope="trip" targetId="t" itemName="The itinerary" />;

  it("sends nothing once the person may no longer change the plan, though the form is submitted", () => {
    const { rerender } = show(dialog());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Stay a night longer" } });
    // Permission lost while the dialog is open (signed out, made family, a preview).
    people.readOnly = true;
    rerender(<MemoryRouter>{dialog()}</MemoryRouter>);
    const send = screen.getByRole("button", { name: c.send });
    expect(send).toBeDisabled();
    fireEvent.submit(document.getElementById(send.getAttribute("form")!)!);
    expect(people.addBacklog).not.toHaveBeenCalled();
  });

  it.each([[false, "It becomes a proposal for all of you"], [true, "Everyone can see it on Ideas."]])("once saved, says what happens to it (no assistant: %s; roadmap G.9)", async (byHand, words) => {
    people.byHand = byHand;
    try {
      show(dialog());
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Stay a night longer" } });
      fireEvent.submit(document.getElementById(screen.getByRole("button", { name: c.send }).getAttribute("form")!)!);
      await waitFor(() => expect(said).toHaveBeenCalledTimes(1));
      expect(said.mock.calls[0][0]).toContain(words);
    } finally {
      people.byHand = false;
      said.mockClear();
    }
  });

  it("sends the suggestion while the person may", () => {
    show(dialog());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Stay a night longer" } });
    fireEvent.submit(document.getElementById(screen.getByRole("button", { name: c.send }).getAttribute("form")!)!);
    expect(people.addBacklog).toHaveBeenCalledTimes(1);
  });
});
