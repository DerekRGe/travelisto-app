// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/lib/toast";
import { Toaster } from "./Toaster";

const addDialog = () => document.body.appendChild(document.createElement("dialog"));
const live = () => document.querySelector("[aria-live]") as HTMLElement;

afterEach(() => {
  cleanup();
  for (const d of document.querySelectorAll("dialog")) d.remove();
});

describe("Toaster", () => {
  it("follows the most recently opened dialog, even one earlier in the page, and returns to body", async () => {
    const first = addDialog();
    const second = addDialog();
    render(<Toaster />);
    const region = live();
    expect(region.parentElement?.parentElement).toBe(document.body);

    second.setAttribute("open", "");
    await waitFor(() => expect(second.contains(region)).toBe(true));
    first.setAttribute("open", "");
    await waitFor(() => expect(first.contains(region)).toBe(true));

    first.removeAttribute("open");
    await waitFor(() => expect(second.contains(region)).toBe(true));
    second.remove();
    await waitFor(() => expect(region.parentElement?.parentElement).toBe(document.body));
    // The same node throughout: the live region was never remounted.
    expect(live()).toBe(region);
  });

  it("keeps an Undo working while it sits inside a dialog", async () => {
    const d = addDialog();
    d.setAttribute("open", "");
    render(<Toaster />);
    const onClick = vi.fn();
    act(() => {
      toast({ message: "Ticked", action: { label: "Undo", onClick } });
    });
    const undo = screen.getByText("Undo");
    await waitFor(() => expect(d.contains(undo)).toBe(true));
    act(() => undo.click());
    expect(onClick).toHaveBeenCalledOnce();
  });
});
