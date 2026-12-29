// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowMenu } from "./RowMenu";

afterEach(cleanup);

const items = (onSelect = vi.fn()) => [{ id: "time", label: "Change time", onSelect }];
const menu = (name: string) => screen.getByRole("menu", { name });

describe("RowMenu's panel", () => {
  it("opens inside the sheet it was pressed in, where a modal lets it be pressed", () => {
    const onSelect = vi.fn();
    render(
      <dialog open aria-label="Stop">
        <RowMenu label="Change Potluck" trigger="Change…" items={items(onSelect)} />
      </dialog>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Change Potluck" }));
    const panel = menu("Change Potluck");
    expect(panel.parentElement?.tagName).toBe("DIALOG");
    // At its button, not centred as a popover is by default (jsdom has no popovers; a browser puts it in the top layer).
    expect(panel.style.margin).toBe("0px");
    fireEvent.click(screen.getByRole("menuitem", { name: "Change time" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens in the page outside a sheet", () => {
    render(<RowMenu label="More for Pack a coat" trigger="…" items={items()} />);
    fireEvent.click(screen.getByRole("button", { name: "More for Pack a coat" }));
    expect(menu("More for Pack a coat").parentElement).toBe(document.body);
  });
});
