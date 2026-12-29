// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HelpTip } from "./HelpTip";

afterEach(cleanup);

const show = () =>
  render(
    <div>
      <p>Outside</p>
      <HelpTip label="About this bar">How to read it.</HelpTip>
    </div>,
  );
const button = () => screen.getByRole("button", { name: "About this bar" });

describe("HelpTip", () => {
  it("is a named button that opens its note on a click and closes it on a second", () => {
    show();
    expect(button()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("How to read it.")).toBeNull();
    fireEvent.click(button());
    expect(button()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("How to read it.")).toBeInTheDocument();
    expect(button().getAttribute("aria-controls")).toBe(screen.getByText("How to read it.").id);
    fireEvent.click(button());
    expect(screen.queryByText("How to read it.")).toBeNull();
  });

  it("closes on Escape and puts focus back on the button", () => {
    show();
    fireEvent.click(button());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText("How to read it.")).toBeNull();
    expect(button()).toHaveFocus();
  });

  it("closes on a tap outside but not on a tap inside the note", () => {
    show();
    fireEvent.click(button());
    fireEvent.pointerDown(screen.getByText("How to read it."));
    expect(screen.getByText("How to read it.")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByText("Outside"));
    expect(screen.queryByText("How to read it.")).toBeNull();
  });

  it("closes when the page scrolls under it, but not when the note itself scrolls", () => {
    show();
    fireEvent.click(button());
    fireEvent.scroll(screen.getByText("How to read it."));
    expect(screen.getByText("How to read it.")).toBeInTheDocument();
    fireEvent.scroll(window);
    expect(screen.queryByText("How to read it.")).toBeNull();
  });
});
