// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chip } from "./Chip";

afterEach(cleanup);

describe("Chip", () => {
  it("is a toggle button whose state is aria-pressed", () => {
    const { rerender } = render(<Chip pressed={false} onClick={() => {}}>Lagos</Chip>);
    const b = screen.getByRole("button", { name: "Lagos" });
    expect(b.getAttribute("aria-pressed")).toBe("false");
    expect(b.getAttribute("type")).toBe("button");
    rerender(<Chip pressed onClick={() => {}}>Lagos</Chip>);
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(b.className).toContain("bg-ink");
  });

  it("shows an optional count and icon, and fires onClick (also from the keyboard's click)", () => {
    const onClick = vi.fn();
    render(
      <Chip pressed={false} count={3} icon={<i data-testid="ic" />} onClick={onClick}>
        Food
      </Chip>,
    );
    expect(screen.getByText("3").className).toContain("chip-count");
    expect(screen.getByTestId("ic")).toBeTruthy();
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders a zero count (not hidden as falsy)", () => {
    render(<Chip pressed={false} count={0}>Empty</Chip>);
    expect(screen.getByText("0")).toBeTruthy();
  });
});
