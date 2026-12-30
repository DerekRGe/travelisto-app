// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Lang, useLang } from "@/i18n";
import type { PlanChange } from "@/lib/plan-history";
import type { Assistant } from "@/shared/assistants";
import { installFixtureSettings } from "@/test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";
import { AssistantName, withAssistantName } from "./AssistantName";
import { Avatar } from "./Avatar";
import { ChangeList } from "./history/ChangeList";

// Undefined: no provider, or the state not loaded.
const status = vi.hoisted(() => ({ assistant: undefined as unknown, older: false }));
vi.mock("@/lib/people", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/people")>()),
  useOptionalPeople: () => (status.assistant || status.older ? ({ state: { triage: { assistant: status.assistant as Assistant } } } satisfies PeopleData as never) : null),
} satisfies PeopleMock));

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
  it("is a name to tap that opens a sheet saying what it does", () => {
    render(<AssistantName />);
    fireEvent.click(screen.getByRole("button", { name: "Robotita" }));
    expect(screen.getByText("Who is Robotita?")).toBeTruthy();
    expect(screen.getByText(/Robotita is the trip's assistant\. It is an AI working for this trip/)).toBeTruthy();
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

describe("which AI the sheet names (roadmap G.5)", () => {
  const setLang = (l: Lang) => {
    const hook = renderHook(() => useLang());
    act(() => hook.result.current.setLang(l));
    hook.unmount();
  };
  afterEach(() => {
    cleanup();
    status.assistant = undefined;
    status.older = false;
    setLang("en");
  });

  it.each([
    ["claude", "en", "It is Claude, an AI made by Anthropic, working for this trip."],
    ["claude", "es-MX", "Es Claude, una IA hecha por Anthropic, que trabaja para este viaje."],
    ["chatgpt", "en", "It is ChatGPT, an AI made by OpenAI, working for this trip."],
    ["chatgpt", "es-MX", "Es ChatGPT, una IA hecha por OpenAI, que trabaja para este viaje."],
    ["gemini", "en", "It is Gemini, an AI made by Google, working for this trip."],
    ["gemini", "es-MX", "Es Gemini, una IA hecha por Google, que trabaja para este viaje."],
    [undefined, "en", "It is an AI working for this trip."],
    [undefined, "es-MX", "Es una IA que trabaja para este viaje."],
  ] as const)("%s (%s)", (assistant, lang, sentence) => {
    setLang(lang);
    status.assistant = assistant;
    render(<AssistantName />);
    fireEvent.click(screen.getByRole("button", { name: "Robotita" }));
    const text = document.querySelector("dialog")?.textContent ?? "";
    expect(text).toContain(sentence);
    if (assistant !== "claude") expect(text).not.toMatch(/Claude|Anthropic/);
  });

  it("names no AI when a loaded state says nothing about it (an older Worker)", () => {
    status.older = true;
    render(<AssistantName />);
    fireEvent.click(screen.getByRole("button", { name: "Robotita" }));
    const text = document.querySelector("dialog")?.textContent ?? "";
    expect(text).toContain("It is an AI working for this trip.");
    expect(text).not.toMatch(/Claude|Anthropic/);
  });
});
