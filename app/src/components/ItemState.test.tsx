// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ItemState, itemState, STATE_META, stateWords, type StateKind } from "./ItemState";

afterEach(cleanup);

describe("ItemState, the one status part (roadmap D.8, W-F17)", () => {
  it("every state has its words, a role colour and a mark", () => {
    for (const k of Object.keys(STATE_META) as StateKind[]) {
      expect(stateWords(k), k).toBeTruthy();
      expect(STATE_META[k].role, k).toMatch(/^text-(ink|ink-2|ink-3|positive|highlight)$/);
      expect(STATE_META[k].mark, k).toBeTruthy();
    }
  });

  it("lateness is told in ink with the problem mark, never in the accent (D.5); no state is the accent", () => {
    expect(STATE_META.late.role).toBe("text-ink");
    expect(Object.values(STATE_META).some((m) => m.role.includes("accent"))).toBe(false);
  });

  it("is never colour alone: a mark and words, always", () => {
    render(<ItemState state="toPay" words="790 XYZ to pay" />);
    const el = screen.getByText("790 XYZ to pay");
    expect(el.querySelector("svg")).not.toBeNull();
  });

  it("reads a plan item's state, a booking first", () => {
    expect(itemState("chosen", true)).toBe("booked");
    expect(itemState("booked")).toBe("booked");
    expect(itemState("chosen")).toBe("chosen");
    expect(itemState("shortlisted")).toBe("shortlisted");
    expect(itemState("rejected")).toBe("rejected");
    expect(itemState("suggested")).toBe("idea");
  });
});
