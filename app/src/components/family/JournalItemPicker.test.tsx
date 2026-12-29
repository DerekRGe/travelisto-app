// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalItem } from "@/shared/api";
import { JournalItemPicker } from "./JournalItemPicker";
import type { ContentMock, ContentResult, ItemsMock } from "@/test/typed-mocks";

const items: JournalItem[] = [
  { id: "a", kind: "restaurant", name: "Noodles one" },
  { id: "b", kind: "restaurant", name: "Noodles two" },
] as JournalItem[];
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: undefined } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", () => ({ useItemIndex: () => new Map() } satisfies ItemsMock));
vi.mock("@/lib/journal-items", () => ({ dayItems: () => [], searchItems: (_: unknown, q: string) => (q.trim() && q !== "zzz" ? items : []) }));
vi.mock("./JournalPostCard", () => ({ JournalItemLine: ({ item }: { item: JournalItem }) => <span>{item.name}</span> }));

const onChange = vi.fn();
const scroll = vi.fn();
beforeEach(() => {
  onChange.mockClear();
  scroll.mockClear();
  HTMLElement.prototype.scrollIntoView = scroll;
});

const setup = (q: string) => {
  render(<JournalItemPicker date="2026-11-09" value={[]} onChange={onChange} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: q } });
  return input;
};

describe("JournalItemPicker", () => {
  it("confirming a character with Enter doesn't pick and doesn't submit", () => {
    const input = setup("Noodles");
    // keyCode 229 is what browsers send during composition; isComposing the newer signal.
    const notCancelled = fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(notCancelled).toBe(false);
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("arrows move the active option, scroll it into view, and Enter picks it", () => {
    const input = setup("Noodles");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const options = screen.getAllByRole("option");
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith([items[1]]);
  });

  it("Escape clears, and the combobox stops pointing at a list that's gone", () => {
    const input = setup("Noodles");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-controls")!)).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-controls")).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
  });

  it.each(["", "   "])("Enter with the search %j doesn't post the form", (q) => {
    render(<JournalItemPicker date="2026-11-09" value={[]} onChange={onChange} />);
    const input = screen.getByRole("combobox");
    if (q) fireEvent.change(input, { target: { value: q } });
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Enter with no match doesn't post the form", () => {
    expect(fireEvent.keyDown(setup("zzz"), { key: "Enter" })).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
});
