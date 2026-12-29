// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
import { PeopleNamesCard } from "./PeopleNamesCard";

const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let sent: unknown[];
let answers: unknown[];

beforeEach(() => {
  sent = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    sent.push(JSON.parse(String(init?.body ?? "{}")));
    return reply(answers.length > 1 ? answers.shift() : answers[0]);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("rows that still name people by name, on the owner's Edit plan", () => {
  it("says nothing when the draft has none", async () => {
    answers = [{ converted: 0, ambiguous: [], unmatched: [] }];
    const { container } = render(<PeopleNamesCard onConverted={() => {}} />);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(container.textContent).toBe("");
  });

  it("asks first (a report), converts on the owner's press, lists what needs them, and reloads the draft", async () => {
    const left = { where: "items/hotels: ch-c", field: "suggested_by", name: "Sam" };
    answers = [{ converted: 33, ambiguous: [left], unmatched: [] }, { converted: 33, ambiguous: [left], unmatched: [], applied: true }];
    const onConverted = vi.fn();
    render(<PeopleNamesCard onConverted={onConverted} />);
    await screen.findByText("Some rows still name people by name");
    expect(sent).toEqual([{}]);
    expect(screen.getByText('items/hotels: ch-c (suggested_by): "Sam"')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change 33" }));
    await waitFor(() => expect(onConverted).toHaveBeenCalledTimes(1));
    expect(sent).toEqual([{}, { apply: true }]);
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    expect(screen.getByText('items/hotels: ch-c (suggested_by): "Sam"'), "what needs the owner stays listed").toBeTruthy();
  });
});
