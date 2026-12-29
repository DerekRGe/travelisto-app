// @vitest-environment jsdom
/** Two members of one trip share a display name (roadmap 3.16): the spend form tells them apart and sends the one that was picked. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setRoster } from "@/lib/roster";
import { ExpenseDialog } from "./ExpenseDialog";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const saveExpense = vi.hoisted(() => vi.fn(async () => ({ queued: false, row: {} })));
const roster = [{ id: "u-sam1", name: "Sam" }, { id: "u-sam2", name: "Sam" }, { id: "u-alex", name: "Alex" }];
vi.mock("@/lib/people", () => ({
  usePeople: () => ({ myId: "u-sam2", myName: "Sam", travelers: ["Sam", "Sam", "Alex"], roster, saveExpense } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/currency", () => ({ useDisplayCurrency: () => ({ cur: "AUD", setCur: () => {} }), useShownCurrency: () => "AUD" }));
vi.mock("@/lib/fx", () => ({ useFxFor: () => ({ date: "2027-01-04", rate_date: "2027-01-04", rates: { AUD: 5, USD: 7, CAD: 5 }, source: "ecb" }) }));

beforeEach(() => {
  localStorage.clear();
  setRoster(roster);
  saveExpense.mockClear();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("offers the two Sams as two chips, and sends the account ids of the payer and of each person in the split", async () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  const paid = screen.getByRole("group", { name: "Paid by" });
  expect(paid.querySelectorAll("button")).toHaveLength(3);
  // The viewer is the second Sam: the form starts with them paying.
  expect(within(paid).getByRole("button", { name: /Sam \(2\)/, pressed: true })).toBeInTheDocument();
  fireEvent.click(within(paid).getByRole("button", { name: "Sam (1)", pressed: false }));
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "90" } });
  fireEvent.change(screen.getByRole("textbox", { name: /What for/ }), { target: { value: "Dinner" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  expect(saveExpense).toHaveBeenCalledTimes(1);
  const [sent] = saveExpense.mock.calls[0] as unknown as [{ paid_by: string; split: string[] }];
  expect(sent.paid_by).toBe("u-sam1");
  expect(sent.split).toEqual(["u-sam1", "u-sam2", "u-alex"]);
});

it("an even split can leave out one Sam and keep the other", async () => {
  render(<ExpenseDialog open onClose={() => {}} />);
  const group = screen.getByRole("group", { name: "Split between" });
  fireEvent.click(group.querySelector("button[aria-pressed='true']:nth-of-type(1)") as HTMLElement); // Sam (1) off
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "30" } });
  fireEvent.change(screen.getByRole("textbox", { name: /What for/ }), { target: { value: "Taxi" } });
  await act(async () => { fireEvent.submit(screen.getByRole("textbox", { name: "Amount" }).closest("form") as HTMLFormElement); });
  const [sent] = saveExpense.mock.calls[0] as unknown as [{ split: string[] }];
  expect(sent.split).toEqual(["u-sam2", "u-alex"]);
});
