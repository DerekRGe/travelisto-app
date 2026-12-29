// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanChange } from "@/lib/plan-history";
import { installFixtureSettings } from "@/test/trip-settings";
import { AssistantName, withAssistantName } from "./AssistantName";
import { Avatar } from "./Avatar";
import { ChangeList } from "./history/ChangeList";

installFixtureSettings();
// jsdom has no <dialog> methods (the same stand-ins as Dialog.test.tsx).
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("Robotita's avatar", () => {
  it("is a robot drawing (lucide's Bot), never a letter, for the `triage` id or name, and says Robotita", () => {
    const { container } = render(
      <>
        <Avatar name="triage" />
        <Avatar name="whatever the Worker sent" id="triage" />
      </>,
    );
    const robots = container.querySelectorAll("[data-assistant]");
    expect(robots).toHaveLength(2);
    for (const r of robots) {
      expect(r.querySelector("svg.lucide")).not.toBeNull();
      expect(r.textContent).toBe("");
      expect(r.getAttribute("aria-label")).toBe("Robotita");
    }
  });

  it("a person keeps their initial", () => {
    const { container } = render(<Avatar name="Blair" id="u-blair" />);
    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toBe("B");
  });
});

describe("Robotita, the trip's assistant", () => {
  it("is a name to tap that opens a sheet saying it is Claude and what it does", () => {
    render(<AssistantName />);
    fireEvent.click(screen.getByRole("button", { name: "Robotita" }));
    expect(screen.getByText("Who is Robotita?")).toBeTruthy();
    expect(screen.getByText(/Robotita is the trip's assistant\. It is Claude/)).toBeTruthy();
    expect(screen.getByText(/adds what fits to the plan/)).toBeTruthy();
    expect(screen.getByText(/Big ones wait for the trip's owner/)).toBeTruthy();
    expect(document.querySelector("dialog [data-assistant] svg.lucide"), "the sheet's header shows the robot").not.toBeNull();
  });

  it("in a sentence (a <p>), keeps its sheet out of the paragraph: a <dialog> inside a <p> is invalid HTML and React warns", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(<p>{withAssistantName("Added by Robotita on Tue", true)}</p>);
    fireEvent.click(screen.getByRole("button", { name: "Robotita" }));
    expect(container.querySelector("p dialog")).toBeNull();
    expect(document.querySelector("dialog[open]")).not.toBeNull();
    expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => /descendant|cannot contain/i.test(m))).toEqual([]);
    warn.mockRestore();
  });

  it("is made a name to tap only in a sentence the assistant wrote: a traveler who shares the name stays text", () => {
    const { container } = render(<p>{withAssistantName("Published by Robotita", false)}</p>);
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toBe("Published by Robotita");
  });

  it("History names a change the routine made (`triage`) as Robotita, never as the id", () => {
    const change = (by_id: string, by: string): PlanChange => ({ id: by_id === "triage" ? 1 : 2, at: "2026-11-28T02:32:11.539Z", by, by_id, tbl: "plan_items", row: "x", action: "add", version: 5, discarded: false, diff: null });
    const { container } = render(<ChangeList label="Changes" changes={[change("triage", "triage"), change("u-blair", "Blair")]} />);
    const lines = [...container.querySelectorAll("li > p.text-xs")].map((p) => p.textContent ?? "");
    expect(lines[0]).toMatch(/ by Robotita$/);
    expect(lines[1]).toMatch(/ by Blair$/);
    expect(container.textContent).not.toMatch(/by triage/);
    expect(screen.getAllByRole("button", { name: "Robotita" })).toHaveLength(1);
  });
});
