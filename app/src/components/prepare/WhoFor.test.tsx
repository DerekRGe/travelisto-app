// @vitest-environment jsdom
/**
 * Who a prep task is for (2026-12-02): the picker in the task sheet and in Add a task, who may use it, and how a task that is for
 * other travelers shows to me (listed, with nothing to tick).
 */
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrepCustom } from "@/shared/api";
import type { PrepTask } from "@/shared/schema";
import { useLang } from "@/i18n";
import { isMe } from "@/lib/identity";
import { setKnownPeople } from "@/lib/roster";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const ROSTER = [
  { id: "seed-alex", name: "Alex" },
  { id: "seed-blair", name: "Blair" },
  { id: "seed-casey", name: "Casey" },
];
const state = { custom: [] as PrepCustom[], admin: false, readOnly: false, isTraveler: true };
const setPrepAudience = vi.fn(async (_id: string, _ids: string[] | null) => {});
const addPrepTask = vi.fn(async (_input: unknown) => ({}));
const tick = vi.fn(async () => {});
const people = () => ({
  me: { name: "Blair" },
  myId: "seed-blair",
  isMe: (id?: string | null, name?: string | null) => isMe({ id: "seed-blair", name: "Blair" }, id, name),
  viewer: { admin: state.admin },
  roster: ROSTER,
  isTraveler: state.isTraveler,
  readOnly: state.readOnly,
  online: true,
  prepOverrides: [],
  prepCustom: state.custom,
  isTicked: () => undefined,
  tick,
  setPrepOverride: vi.fn(async () => {}),
  setPrepAudience,
  addPrepTask,
} satisfies PeopleData);
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people(), useOptionalPeople: () => people() } satisfies PeopleMock));

const task = (over: Partial<PrepTask>): PrepTask => ({ id: "prep-permit", topic: "entry", status: "active", title: "Apply for the permit", who: "all", minutes: 5, steps: [], aliases: [], items: [], ...over });
const custom = (over: Partial<PrepCustom>): PrepCustom => ({ id: "pc-abc123", topic: "entry", title: "Apply for the permit", who: "group", created_by: "Blair", created_by_id: "seed-blair", created_at: "2026-11-06T09:00:00.000Z", status: "active", due: null, ...over });
/** The plan's own task ids. */
let planIds: string[] = [];
/** The prep state's tasks as they are now (the sheet finds its task here once it has left the list it opened from). */
let now: PrepTask[] = [];
const fakePrep = () => ({
  tasks: now,
  skipped: [] as PrepTask[],
  allTasks: now,
  me: "Blair",
  people: people(),
  travelers: ["Alex", "Blair", "Casey"],
  today: "2026-11-05",
  isDone: () => false,
  doneForAll: () => false,
  isBooked: () => false,
  finishedBy: () => [] as string[],
  needs: () => true,
  itemsOf: () => [],
  skippedForMe: () => false,
  addedBy: (t: PrepTask) => state.custom.find((c) => c.id === t.id)?.created_by,
  isPlanTask: (t: PrepTask) => planIds.includes(t.id),
  overrideOf: () => ({}),
});

const { WhoFor } = await import("./WhoFor");
const { TaskRows } = await import("./TaskRows");
const { AddTaskButton } = await import("./AddTask");
const { customTask } = await import("@/lib/prep");

const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  // jsdom has neither: the sheet is a <dialog>, and it scrolls itself to the top when it opens.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  HTMLElement.prototype.scrollTo ??= () => {};
  state.custom = [];
  state.admin = false;
  state.readOnly = false;
  state.isTraveler = true;
  planIds = [];
  now = [];
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("who a task added in the app is for", () => {
  it("whoever added it picks travelers by name, and their account ids are saved", () => {
    state.custom = [custom({})];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("All the travelers")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change Who it's for" }));
    // One question with two answers, named for a screen reader; the people are a group of tick boxes under the second.
    const question = screen.getByRole("group", { name: "Who it's for" });
    expect(within(question).getByRole("radio", { name: "All the travelers" })).toBeChecked();
    fireEvent.click(within(question).getByRole("radio", { name: "Only some travelers" }));
    const boxes = within(screen.getByRole("group", { name: "Only some travelers" })).getAllByRole("checkbox");
    // Me first and ticked to start with, then the others.
    expect(boxes.map((b) => b.closest("label")?.textContent)).toEqual(["Blair (you)", "Alex", "Casey"]);
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, false]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Casey" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Blair (you)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setPrepAudience).toHaveBeenCalledWith("pc-abc123", ["seed-casey"]);
  });

  it("asks for at least one traveler, and saves nobody named as everyone", () => {
    state.custom = [custom({ audience_ids: ["seed-casey"] })];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("Casey")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change Who it's for" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Casey" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setPrepAudience).not.toHaveBeenCalled();
    const some = screen.getByRole("radio", { name: "Only some travelers" });
    expect(some).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(some.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Tick at least one traveler, or choose another answer.");
    fireEvent.click(screen.getByRole("radio", { name: "All the travelers" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setPrepAudience).toHaveBeenCalledWith("pc-abc123", null);
  });

  it("keeps someone who has left the trip on the list, under the name they had", () => {
    setKnownPeople({ "seed-dana": { name: "Dana" } });
    state.custom = [custom({ audience_ids: ["seed-dana", "seed-casey"] })];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("Dana and Casey")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change Who it's for" }));
    expect(screen.getByRole("checkbox", { name: "Dana" })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Alex" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setPrepAudience).toHaveBeenCalledWith("pc-abc123", ["seed-dana", "seed-casey", "seed-alex"]);
  });

  it("is changed only by whoever added it or an owner, and never while the app is read-only or the task is just one person's", () => {
    state.custom = [custom({ created_by: "Casey", created_by_id: "seed-casey" })];
    const view = show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    view.unmount();
    state.admin = true;
    const owner = show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByRole("button", { name: /Change/ })).toBeInTheDocument();
    owner.unmount();
    state.readOnly = true;
    const offline = show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    offline.unmount();
    state.readOnly = false;
    state.custom = [custom({ who: "me" })];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
  });
});

describe("in Spanish", () => {
  afterEach(() => renderHook(() => useLang()).result.current.setLang("en"));

  it("asks in the words a trip document uses, and says plainly that the others see whose task it is", () => {
    renderHook(() => useLang()).result.current.setLang("es-MX");
    state.custom = [custom({})];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("Todos los viajeros")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cambiar Para quién es" }));
    fireEvent.click(screen.getByRole("radio", { name: "Solo algunos viajeros" }));
    expect(screen.getByText("Cada persona lo marca por su cuenta. Los demás también lo ven, con los nombres de quienes lo tienen que hacer.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Blair (tú)" })).toBeChecked();
  });
});

describe("who added it is their account, not their name", () => {
  it("someone else who has my name never gets the Change, nor does a row with no account id (the server checks the id)", () => {
    // Two people called Blair: the other one added it.
    state.custom = [custom({ created_by: "Blair", created_by_id: "seed-blair-2" })];
    const other = show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("All the travelers")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    other.unmount();
    state.custom = [custom({ created_by: "Blair", created_by_id: undefined })];
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    expect(screen.getByText("All the travelers")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
  });

  it("stays open while it saves and closes once saved; a refused save keeps the choice on screen", async () => {
    state.custom = [custom({})];
    let settle!: { ok: () => void; fail: () => void };
    setPrepAudience.mockImplementation(() => new Promise<void>((ok, fail) => (settle = { ok: () => ok(), fail: () => fail(new Error("refused")) })));
    show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Change Who it's for" }));
    fireEvent.click(screen.getByRole("radio", { name: "Only some travelers" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Casey" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    // Sending: the form is still there, and Save cannot be pressed twice.
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Casey" })).toBeChecked();
    await act(async () => settle.fail());
    // Refused: still open, the same choice, Save again.
    expect(screen.getByRole("checkbox", { name: "Casey" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Only some travelers" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(setPrepAudience).toHaveBeenLastCalledWith("pc-abc123", ["seed-blair", "seed-casey"]);
    await act(async () => settle.ok());
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change Who it's for" })).toBeInTheDocument();
    // Back to the stand-in that resolves at once (mockReset returns a vi.fn to the implementation it was made with).
    setPrepAudience.mockReset();
  });

  it("is asked again while the form is open: losing the right closes it, and nothing is sent", () => {
    state.custom = [custom({})];
    const view = show(<WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Change Who it's for" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    // The app went read-only meanwhile (say the trip was archived).
    state.readOnly = true;
    view.rerender(
      <MemoryRouter>
        <WhoFor task={customTask(state.custom[0])} prep={fakePrep() as never} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    expect(setPrepAudience).not.toHaveBeenCalled();
  });
});

describe("a task whose sheet is open when I leave who it is for", () => {
  const rows = (tasks: PrepTask[]) => (
    <MemoryRouter>
      <TaskRows tasks={tasks} prep={fakePrep() as never} />
    </MemoryRouter>
  );

  it("shows as someone else's, with nothing to tick, and sends no completion", () => {
    state.custom = [custom({ audience_ids: ["seed-blair"] })];
    now = [customTask(state.custom[0])];
    const view = render(rows(now));
    fireEvent.click(screen.getByRole("button", { name: /^Apply for the permit/ }));
    expect(screen.getByRole("button", { name: "Mark done" })).toBeInTheDocument();
    // Whoever added it names Casey instead: it leaves my list while its sheet is open.
    state.custom = [custom({ audience_ids: ["seed-casey"] })];
    now = [customTask(state.custom[0])];
    view.rerender(rows([]));
    expect(screen.getByText("This one is for Casey, so there is nothing for you to tick.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
    expect(tick).not.toHaveBeenCalled();
  });

  it("puts Who it's for before Why, and its edit control is a bordered button (2026-12-03)", () => {
    state.custom = [custom({})];
    now = [{ ...customTask(state.custom[0]), why: "Without it the border says no." }];
    render(rows(now));
    fireEvent.click(screen.getByRole("button", { name: /^Apply for the permit/ }));
    const who = screen.getByRole("heading", { name: "Who it's for" });
    const why = screen.getByRole("heading", { name: "Why" });
    expect(who.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change Who it's for" })).toHaveClass("btn", "btn-secondary", "btn-sm");
  });

  it("closes once the task is gone", () => {
    state.custom = [custom({ audience_ids: ["seed-blair"] })];
    now = [customTask(state.custom[0])];
    const view = render(rows(now));
    fireEvent.click(screen.getByRole("button", { name: /^Apply for the permit/ }));
    expect(screen.getByRole("button", { name: "Mark done" })).toBeInTheDocument();
    state.custom = [];
    now = [];
    view.rerender(rows([]));
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("who a task of the plan is for", () => {
  it("is changed in the plan's edit form, where a traveler may edit the row; a guide's tick box has no row to edit", () => {
    planIds = ["prep-permit"];
    const view = show(<WhoFor task={task({ who: "seed-casey" })} prep={fakePrep() as never} />);
    expect(screen.getByText("Casey")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Edit/ })).toHaveAttribute("href", "/plan/edit/prep-tasks/prep-permit");
    expect(screen.getByRole("link", { name: /Edit/ })).toHaveClass("btn", "btn-secondary", "btn-sm");
    expect(screen.queryByRole("button", { name: /Change/ })).toBeNull();
    view.unmount();
    show(<WhoFor task={task({ id: "prepare/packing#socks" })} prep={fakePrep() as never} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("a task for other travelers, in the full list", () => {
  it("is listed with their names and nothing for me to tick or set aside; its sheet says why", () => {
    show(<TaskRows tasks={[task({ who: "seed-casey" }), task({ id: "prep-mine", title: "Check your passport" })]} prep={fakePrep() as never} everyone />);
    expect(screen.getByText(/Casey only/)).toBeInTheDocument();
    // Only my own task has a tick box and a menu.
    expect(screen.getAllByRole("checkbox").map((b) => b.getAttribute("aria-label"))).toEqual(["Mark done: Check your passport"]);
    expect(screen.queryByRole("button", { name: "More for Apply for the permit" })).toBeNull();
    expect(screen.getByRole("button", { name: "More for Check your passport" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Apply for the permit/ }));
    expect(screen.getByText("This one is for Casey, so there is nothing for you to tick.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("Add a task", () => {
  it("adds a task for named travelers as a group task that lists their account ids", async () => {
    show(<AddTaskButton prep={fakePrep() as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a task" }));
    fireEvent.change(screen.getByLabelText("What needs doing?"), { target: { value: "Apply for the permit" } });
    const who = screen.getByRole("group", { name: "Who it's for" });
    fireEvent.click(within(who).getByRole("button", { name: "Only some travelers" }));
    // Nobody ticked: it says so and sends nothing.
    fireEvent.click(screen.getByRole("checkbox", { name: "Blair (you)" }));
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Tick at least one traveler, or choose another answer.");
    expect(addPrepTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Alex" }));
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    expect(addPrepTask).toHaveBeenCalledWith({ topic: "bookings", title: "Apply for the permit", who: "group", due: null, audience_ids: ["seed-alex"] });
  });

  it("leaves a task for the group or just me as it was: nobody named", () => {
    show(<AddTaskButton prep={fakePrep() as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Add a task" }));
    fireEvent.change(screen.getByLabelText("What needs doing?"), { target: { value: "Buy a power bank" } });
    fireEvent.click(screen.getByRole("button", { name: "Just me" }));
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));
    expect(addPrepTask).toHaveBeenCalledWith({ topic: "bookings", title: "Buy a power bank", who: "me", due: null });
  });
});
