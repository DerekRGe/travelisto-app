// @vitest-environment jsdom
/** Roadmap G.5: what adding an idea says depends on how the assistant gets to it, and a time is promised only when a change wakes it. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Lang, useLang } from "@/i18n";
import type { TriageStatus } from "@/shared/api";
import { installFixtureSettings } from "@/test/trip-settings";
import type { ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";
import { BacklogComposer } from "./BacklogComposer";

const state = vi.hoisted(() => ({ triage: undefined as unknown, said: [] as string[], write: (): Promise<object> => Promise.resolve({}) }));
vi.mock("@/lib/people", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/people")>()),
  usePeople: () => ({ readOnly: false, online: true, me: { name: "Blair" }, addBacklog: () => state.write(), state: { triage: state.triage as TriageStatus } } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/items", () => ({ useItineraryCities: () => [] } satisfies ItemsMock));
vi.mock("@/lib/group-rules", () => ({ useGroupRules: () => ({ proposal_rule: "majority" }), byRule: () => "" }));
vi.mock("@/lib/toast", () => ({ toast: { success: (m: string) => void state.said.push(m) } }));
vi.mock("./ItemPicker", () => ({ ItemPicker: () => null }));

installFixtureSettings();
const setLang = (l: Lang) => {
  const hook = renderHook(() => useLang());
  act(() => hook.result.current.setLang(l));
  hook.unmount();
};
afterEach(() => {
  cleanup();
  setLang("en");
  state.said.length = 0;
  state.write = () => Promise.resolve({});
});

async function add(lang: Lang, triage: Partial<TriageStatus> | undefined): Promise<string> {
  setLang(lang);
  state.triage = triage;
  render(<BacklogComposer />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Tea house" } });
  fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  await waitFor(() => expect(state.said).toHaveLength(1));
  return state.said[0];
}

describe("what adding an idea says", () => {
  it.each([
    ["a change wakes it", "en", { enabled: true }, "Added. It'll be worked into the plan within about half an hour."],
    ["a change wakes it", "es-MX", { enabled: true }, "Listo. Se integra al plan en una media hora."],
    ["only its schedule runs it", "en", { enabled: false, scheduled: true }, "Added. It'll be worked into the plan the next time Robotita checks the trip."],
    ["only its schedule runs it", "es-MX", { enabled: false, scheduled: true }, "Listo. Se integra al plan la próxima vez que Robotita revise el viaje."],
    ["neither", "en", { enabled: false, scheduled: false }, "Added. The trip owner will work it into the plan."],
    ["neither", "es-MX", { enabled: false, scheduled: false }, "Listo. Quien organiza el viaje la va a integrar al plan."],
    ["an older saved answer", "en", { enabled: false }, "Added. The trip owner will work it into the plan."],
    ["the trip's state has not loaded", "en", undefined, "Added."],
    ["the trip's state has not loaded", "es-MX", undefined, "Listo."],
  ] as const)("when %s (%s)", async (_how, lang, triage, message) => {
    expect(await add(lang, triage)).toBe(message);
  });
});

it("says under the box who adds an idea to the plan (roadmap G.9)", () => {
  state.triage = { enabled: false, by_hand: true };
  const byHand = render(<BacklogComposer />).container.textContent;
  expect(byHand).toContain("Drop an idea → everyone can react → a trip owner adds it to the plan.");
  cleanup();
  state.triage = { enabled: false, by_hand: false };
  expect(render(<BacklogComposer />).container.textContent).not.toContain("a trip owner adds it to the plan");
});

describe("the message waits for the write", () => {
  const submit = () => {
    state.triage = { enabled: true };
    render(<BacklogComposer />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Tea house" } });
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
  };
  const box = () => screen.getByRole("textbox") as HTMLTextAreaElement;

  it("says Added only once the idea is saved", async () => {
    let save = (_: object) => {};
    state.write = () => new Promise<object>((resolve) => (save = resolve));
    submit();
    await act(async () => {});
    expect(state.said).toEqual([]);
    await act(async () => save({}));
    expect(state.said).toHaveLength(1);
    expect(box().value).toBe("");
  });

  it("says nothing and keeps the typed text when the write is refused", async () => {
    state.write = () => Promise.reject(new Error("refused"));
    submit();
    await act(async () => {});
    expect(state.said).toEqual([]);
    expect(box().value).toBe("Tea house");
  });
});
