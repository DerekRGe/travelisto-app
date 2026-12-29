// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExpenseDialog } from "./ExpenseDialog";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const saveExpense = vi.hoisted(() => vi.fn(async () => ({ queued: false, row: {} })));
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ myName: "Alex", travelers: ["Alex", "Blair", "Casey"], roster: [{ id: "u-alex", name: "Alex" }, { id: "u-blair", name: "Blair" }, { id: "u-casey", name: "Casey" }], isMe: () => true, saveExpense } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/currency", () => ({
  useDisplayCurrency: () => ({ cur: "AUD", setCur: () => {} }),
  useShownCurrency: () => "AUD",
}));
vi.mock("@/lib/fx", () => ({
  useFxFor: () => ({ date: "2027-01-04", rate_date: "2027-01-04", rates: { AUD: 5, USD: 7, CAD: 5 }, source: "ecb" }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    this.querySelector<HTMLButtonElement>("button")?.focus();
  } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  } });
});

it("does not steal focus from a chosen field when the initial focus delay expires", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  const description = screen.getByRole("textbox", { name: /What for/ });
  act(() => { description.focus(); });
  act(() => { vi.advanceTimersByTime(100); });
  expect(description).toHaveFocus();
});

it("starts at Amount when no field has been chosen", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  act(() => { vi.advanceTimersByTime(100); });
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveFocus();
});

it("says what a local-currency amount shows as in the viewer's currency, at the rate of the spend's date", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "320" } });
  // The date's rate (mocked: 1 AUD = €5), not today's (no live rate here: the built-in €4.6473). 320 / 5 = 64.
  expect(screen.getAllByText("Shown as A$64.00 · 1 AUD = €5.0000 (ECB 2027-01-04)").length).toBeGreaterThan(0);
});

it("from a 'Did you pay for …?' prompt: the item's title, category, date and currency, just me, amount empty, the other's price as a hint", () => {
  const items = new Map([["wk-hillfield", { id: "wk-hillfield", kind: "experience", name_en: "Hillfield Movie Set", href: "", item: {} }]]) as never;
  render(
    <ExpenseDialog
      open
      onClose={() => {}}
      items={items}
      prefill={{ item_id: "wk-hillfield", description: "Hillfield Movie Set", category: "tickets", date: "2027-02-16", currency: "EUR", hint: "Alex paid €1,574." }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "What for" })).toHaveValue("Hillfield Movie Set");
  expect(screen.getByRole("combobox", { name: "Currency" })).toHaveValue("EUR");
  expect(screen.getByLabelText("Date")).toHaveValue("2027-02-16");
  expect(screen.getByRole("button", { name: /Tickets/ })).toHaveAttribute("aria-pressed", "true");
  // Split: just me.
  expect(screen.getByRole("radio", { name: "Just me" })).toBeChecked();
  expect(screen.getByText("Alex paid €1,574.")).toBeInTheDocument();
  expect(screen.getByText(/For Hillfield Movie Set/)).toBeInTheDocument();
});

it("shows no conversion for an amount already in the viewer's currency", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "50" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Currency" }), { target: { value: "AUD" } });
  expect(screen.queryByText(/Shown as/)).toBeNull();
});

it("Set amounts: shows what's left live and refuses to save until it adds up", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "100" } });
  fireEvent.click(screen.getByRole("radio", { name: "Set amounts" }));
  // Starts from an even split of the amount: 33.34 + 33.33 + 33.33.
  expect(screen.getByRole("textbox", { name: "Alex's part" })).toHaveValue("33.34");
  expect(screen.getByText("Adds up")).toBeInTheDocument();
  fireEvent.change(screen.getByRole("textbox", { name: "Casey's part" }), { target: { value: "" } });
  expect(screen.getByText(/left to assign/)).toHaveTextContent("€33.33 left to assign");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getAllByText("The amounts have to add up to the total.").length).toBeGreaterThan(0);
});

it("a new spend needs no description: the kind and day name it", () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  expect(screen.getByRole("textbox", { name: "What for (optional)" })).toHaveAttribute("placeholder", expect.stringMatching(/^Food · /));
});

it("sends account ids, not display names: the payer, the split and the share keys (A11)", async () => {
  saveExpense.mockClear();
  render(<ExpenseDialog open onClose={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "90" } });
  fireEvent.click(screen.getByRole("radio", { name: "Set amounts" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Alex's part" }), { target: { value: "50" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Blair's part" }), { target: { value: "40" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Casey's part" }), { target: { value: "" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect(saveExpense).toHaveBeenCalledTimes(1);
  const [sent] = saveExpense.mock.calls[0] as unknown as [Record<string, unknown>];
  expect(sent).toMatchObject({ paid_by: "u-alex", split: ["u-alex", "u-blair"], shares: { "u-alex": 50, "u-blair": 40 } });
  expect(JSON.stringify(sent)).not.toMatch(/Alex|Blair|Casey/);
});

const saved = (over: Record<string, unknown>) => ({
  id: "e1", kind: "expense", paid_by: "Alex", paid_by_id: "u-alex", amount: 1234.5, currency: "AUD", description: "Lunch", category: "food", date: "2027-01-04",
  split: ["Alex", "Blair"], split_ids: ["u-alex", "u-blair"], shares: null, created_by: "Alex", created_at: "2027-01-04T00:00:00Z", version: 1, ...over,
});
const resave = async (editing: Record<string, unknown>) => {
  saveExpense.mockClear();
  render(<ExpenseDialog open onClose={() => {}} editing={editing as never} />);
  fireEvent.change(screen.getByRole("textbox", { name: "What for" }), { target: { value: "Dinner" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect(saveExpense).toHaveBeenCalledTimes(1);
  return (saveExpense.mock.calls[0] as unknown as [Record<string, unknown>])[0];
};

it("editing only the description keeps a saved amount: 12.345 yen is not read back as 12345 (the dialog saves cents, so 12.35)", async () => {
  expect(await resave(saved({ amount: 12.345, currency: "JPY" }))).toMatchObject({ amount: 12.35, description: "Dinner" });
  cleanup();
  expect(await resave(saved({ amount: 1234.5, currency: "AUD" }))).toMatchObject({ amount: 1234.5 });
});

it("editing only the description keeps a saved card charge of 12.345 yen", async () => {
  expect(await resave(saved({ amount: 1234.5, currency: "AUD", charged_amount: 12.345, charged_currency: "JPY" }))).toMatchObject({ amount: 1234.5, charged_amount: 12.35 });
});
