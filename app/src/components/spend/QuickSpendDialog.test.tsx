// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuickSpendDialog } from "./QuickSpendDialog";
import type { ContentMock, ContentResult, ItemsMock, PeopleData, PeopleMock } from "@/test/typed-mocks";

const saveExpense = vi.fn(async () => ({ queued: false, row: {} }));
const deleteExpense = vi.fn(async () => undefined);
const item = { id: "ch-lamb", kind: "restaurant" as const, name_en: "Pedro's House of Lamb", city: "lisbon", status: "booked" as const, href: "", item: { date: "2027-02-09" } };
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ myName: "Alex", travelers: ["Alex", "Blair", "Casey"], roster: [{ id: "seed-alex", name: "Alex" }, { id: "seed-blair", name: "Blair" }, { id: "seed-casey", name: "Casey" }], expenses: [], saveExpense, deleteExpense } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { days: [] } } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/items", async (orig) => ({ ...(await orig<typeof import("@/lib/items")>()), useItemIndex: () => new Map([["ch-lamb", item]]), useCities: () => [] } satisfies ItemsMock));

beforeEach(() => {
  localStorage.clear();
  saveExpense.mockClear();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("amount only: the stop fills in everything else, and Enter on the amount saves", async () => {
  const onClose = vi.fn();
  render(<QuickSpendDialog req={{ itemId: "ch-lamb", nonce: 1 }} onClose={onClose} />);
  expect(screen.getByText(/Pedro's House of Lamb · Food · split 3 ways/)).toBeInTheDocument();
  const amount = screen.getByRole("textbox", { name: "Amount" });
  fireEvent.change(amount, { target: { value: "268" } });
  await act(async () => { fireEvent.submit(amount.closest("form") as HTMLFormElement); });
  expect(saveExpense).toHaveBeenCalledTimes(1);
  const [sent, id] = saveExpense.mock.calls[0] as unknown as [Record<string, unknown>, string];
  expect(sent).toMatchObject({ kind: "expense", paid_by: "seed-alex", amount: 268, currency: "EUR", description: "Pedro's House of Lamb", category: "food", date: "2027-02-09", split: ["seed-alex", "seed-blair", "seed-casey"], item_id: "ch-lamb", city: "Lisbon" });
  expect(id).toMatch(/^ex-/);
  expect(onClose).toHaveBeenCalled();
});

it("won't save without an amount", async () => {
  render(<QuickSpendDialog req={{ itemId: "ch-lamb", nonce: 1 }} onClose={() => {}} />);
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect(saveExpense).not.toHaveBeenCalled();
});

it("without an item the description is optional: kind and day name it; the currency is remembered", async () => {
  render(<QuickSpendDialog req={{ nonce: 2, date: "2027-02-12" }} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("radio", { name: "AUD" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.5" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect((saveExpense.mock.calls[0] as unknown as [unknown])[0]).toMatchObject({ amount: 12.5, currency: "AUD", category: "food", date: "2027-02-12", description: "Food · 12 Feb" });
  expect(JSON.parse(localStorage.getItem("spend-last:alex") ?? "{}").currency).toBe("AUD");
});

it("Change then Set amounts saves per-person shares", async () => {
  render(<QuickSpendDialog req={{ nonce: 3, itemId: "ch-lamb" }} onClose={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "90" } });
  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.click(screen.getByRole("radio", { name: "Set amounts" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Alex's part" }), { target: { value: "50" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Blair's part" }), { target: { value: "40" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Casey's part" }), { target: { value: "" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect((saveExpense.mock.calls[0] as unknown as [unknown])[0]).toMatchObject({ paid_by: "seed-alex", split: ["seed-alex", "seed-blair"], shares: { "seed-alex": 50, "seed-blair": 40 } });
});
