// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClampText } from "./ClampText";

// jsdom has no layout: drive scrollHeight/clientHeight and ResizeObserver by hand.
let height = { scroll: 0, client: 0 };
let observed: (() => void) | null = null;
vi.stubGlobal(
  "ResizeObserver",
  class {
    constructor(cb: () => void) {
      observed = cb;
    }
    observe() {}
    disconnect() {
      observed = null;
    }
  },
);
Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => height.scroll });
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => height.client });

afterEach(() => {
  height = { scroll: 0, client: 0 };
});

describe("ClampText", () => {
  it("offers Show more once text that measured 0 high (closed sheet) is laid out and cut off", () => {
    render(<ClampText>{"A long con that runs past two lines on a phone and must stay readable."}</ClampText>);
    expect(screen.queryByRole("button")).toBeNull();
    height = { scroll: 120, client: 40 };
    act(() => observed?.());
    const more = screen.getByRole("button", { name: "Show more" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  });

  it("shows no button when the text fits", () => {
    height = { scroll: 40, client: 40 };
    render(<ClampText>{"Short."}</ClampText>);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
