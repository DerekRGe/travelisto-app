// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrepTask } from "@/shared/schema";

const toasts: { msg: string; action?: { label: string; onClick: () => void } }[] = [];
vi.mock("@/lib/toast", () => ({
  toast: Object.assign(vi.fn(), {
    success: (msg: string, action?: { label: string; onClick: () => void }) => toasts.push({ msg, action }),
    error: vi.fn(),
  }),
}));

const ticks: Record<string, boolean> = {};
const people = {
  me: { name: "Blair" },
  readOnly: false,
  online: true,
  prepOverrides: [] as unknown[],
  isTicked: (id: string, user = "Blair") => ticks[`${id}|${user}`],
  ticksFor: () => [],
  tick: vi.fn(async () => ({})),
  setPrepOverride: vi.fn(async () => {}),
};
const csv = (over: Partial<PrepTask>): PrepTask => ({ id: "prep-esim", topic: "phone", status: "active", title: "Buy an eSIM", who: "all", minutes: 5, steps: [], aliases: [], items: [], due: "2026-11-01", ...over });
let allTasks: PrepTask[] = [];
/** Task ids whose plan items are all booked. */
const booked = new Set<string>();
const fakePrep = () => ({
  me: "Blair",
  people,
  travelers: ["Alex", "Blair", "Casey"],
  today: "2026-11-05",
  allTasks,
  isDone: (t: PrepTask) => booked.has(t.id) || (ticks[`${t.id}|Blair`] ?? false),
  isBooked: (t: PrepTask) => booked.has(t.id),
  finishedBy: () => [] as string[],
  needs: () => true,
  itemsOf: (t: PrepTask) => t.items.map((id) => ({ id, name: `Flight ${id}`, when: "Tue 9 Feb · 09:10", booked: booked.has(t.id), href: `/transport#${id}` })),
  skippedForMe: () => false,
  addedBy: () => undefined,
  overrideOf: () => ({}),
});

vi.mock("./usePrep", async (orig) => ({ ...(await orig<typeof import("./usePrep")>()), usePrep: () => fakePrep() }));

const { TaskRows } = await import("./TaskRows");
const { DocContent } = await import("@/components/DocContent");

beforeEach(() => {
  toasts.length = 0;
  for (const k of Object.keys(ticks)) delete ticks[k];
  booked.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("a task that books plan items", () => {
  it("reads Booked and is ticked for everyone, with nothing to tick or untick, once all of them are booked", () => {
    const task = csv({ id: "book-flights", title: "Book the flights", items: ["fl-out", "fl-home"] });
    booked.add("book-flights");
    render(
      <MemoryRouter>
        <TaskRows tasks={[task]} prep={fakePrep() as never} />
      </MemoryRouter>,
    );
    const box = screen.getByRole("checkbox", { name: "Mark done: Book the flights" });
    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(box.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText(/· Booked/)).toBeTruthy();
  });
});

describe("inline Not needed / No deadline", () => {
  it("asks for me or everyone only when the task is for more than one of us, then offers Undo", async () => {
    const task = csv({});
    render(
      <MemoryRouter>
        <TaskRows tasks={[task]} prep={fakePrep() as never} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More for Buy an eSIM" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Not needed" }));
    // The one-line question follows.
    fireEvent.click(await screen.findByRole("menuitem", { name: "Just me" }));
    expect(people.setPrepOverride).toHaveBeenCalledWith("prep-esim", "me", "skip");
    await waitFor(() => expect(toasts.at(-1)?.action?.label).toBe("Undo"));
    toasts.at(-1)!.action!.onClick();
    expect(people.setPrepOverride).toHaveBeenLastCalledWith("prep-esim", "me", null);
  });

  it("applies at once, without a question, when the task is only mine", async () => {
    render(
      <MemoryRouter>
        <TaskRows tasks={[csv({ who: "seed-blair" })]} prep={fakePrep() as never} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More for Buy an eSIM" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "No deadline" }));
    expect(people.setPrepOverride).toHaveBeenCalledWith("prep-esim", "me", "undated");
  });

  it("says how late an overdue task is, in words", () => {
    render(
      <MemoryRouter>
        <TaskRows tasks={[csv({})]} prep={fakePrep() as never} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/4 days overdue/)).toBeInTheDocument();
  });
});

describe("a guide's tick boxes are prep tasks", () => {
  const html = `<ul class="contains-task-list">
    <li class="task-list-item" data-task-id="prepare/phone#old"><input type="checkbox" disabled> Buy an eSIM</li>
    <li class="task-list-item" data-task-id="prepare/packing#abc"><input type="checkbox" disabled> Passport</li>
  </ul>`;

  it("a box listed as a CSV task's alias shares that task's tick", () => {
    allTasks = [csv({ aliases: ["prepare/phone#old"] })];
    ticks["prep-esim|Blair"] = true;
    render(
      <MemoryRouter>
        <DocContent html={html} topic="phone" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Mark done: Buy an eSIM" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mark done: Buy an eSIM" }));
    expect(people.tick).toHaveBeenCalledWith("prep-esim", false);
  });

  it("an old tick on a box's own id keeps working, and the box gets the row menu", () => {
    allTasks = [];
    ticks["prepare/packing#abc|Blair"] = true;
    render(
      <MemoryRouter>
        <DocContent html={html} topic="packing" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("checkbox", { name: "Mark done: Passport" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "More for Passport" })).toBeInTheDocument();
  });
});
