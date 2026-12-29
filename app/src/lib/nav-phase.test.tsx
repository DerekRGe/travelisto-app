// @vitest-environment jsdom
/**
 * The navigation never changes under someone's hands (lib/nav-phase.ts): the phase moves on, the bars follow only once no
 * sheet is open and no field has focus. And the one line that says they moved (lib/stage-note.ts).
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mode = "final-week";
vi.mock("./phase", () => ({ usePhase: () => ({ mode, end: "2027-02-14" }) }));

const { interactionOpen, useNavMode } = await import("./nav-phase");
const { noteDue, readStage, stageOf, writeStage } = await import("./stage-note");

function Probe() {
  return <p data-testid="mode">{useNavMode()}</p>;
}
const shown = () => screen.getByTestId("mode").textContent;

beforeEach(() => {
  mode = "final-week";
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("the phase the navigation shows", () => {
  it("follows the trip's phase at once when nothing is open", () => {
    const { rerender } = render(<Probe />);
    expect(shown()).toBe("final-week");
    mode = "trip";
    rerender(<Probe />);
    expect(shown()).toBe("trip");
  });

  it("waits while a field has focus, and follows once focus has left it", () => {
    const field = document.body.appendChild(document.createElement("input"));
    const { rerender } = render(<Probe />);
    field.focus();
    expect(interactionOpen()).toBe(true);
    mode = "trip";
    rerender(<Probe />);
    expect(shown()).toBe("final-week");
    act(() => {
      field.blur();
      vi.advanceTimersByTime(1);
    });
    expect(shown()).toBe("trip");
  });

  it("waits while a sheet is open, and follows soon after it closes", () => {
    const sheet = document.body.appendChild(document.createElement("dialog"));
    sheet.setAttribute("open", "");
    const { rerender } = render(<Probe />);
    mode = "after";
    rerender(<Probe />);
    act(() => void vi.advanceTimersByTime(10_000));
    expect(shown()).toBe("final-week");
    sheet.removeAttribute("open");
    act(() => void vi.advanceTimersByTime(3000));
    expect(shown()).toBe("after");
  });
});

describe("the note that the tabs moved", () => {
  it("planning and the final week are one stage: their tabs are the same", () => {
    expect([stageOf("planning"), stageOf("final-week"), stageOf("trip"), stageOf("after")]).toEqual(["before", "before", "trip", "after"]);
  });
  it("is due only on a device that saw another stage's tabs, once the trip has started or ended", () => {
    expect(noteDue(null, "trip")).toBe(false); // someone new: nothing changed for them
    expect(noteDue("before", "before")).toBe(false);
    expect(noteDue("before", "trip")).toBe(true);
    expect(noteDue("trip", "after")).toBe(true);
    expect(noteDue("trip", "trip")).toBe(false);
    expect(noteDue("trip", "before")).toBe(false); // dates moved back: just the planning tabs again
  });
  it("is remembered on the device", () => {
    expect(readStage()).toBeNull();
    writeStage("trip");
    expect(readStage()).toBe("trip");
    localStorage.setItem(Object.keys(localStorage)[0], "nonsense");
    expect(readStage()).toBeNull();
  });
});
