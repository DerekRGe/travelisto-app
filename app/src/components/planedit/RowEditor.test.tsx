// @vitest-environment jsdom
/** The row forms of Edit plan, on the made-up trip's own rows: what Save sends (roadmap E.8). */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_ROOT } from "../../../scripts/content-root";
import { readPlanFolder } from "../../../scripts/plan-folder";
import { collectionOf } from "@/lib/plan-fields";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const source = readPlanFolder(FIXTURE_ROOT);
const m = vi.hoisted(() => ({ write: vi.fn(), data: null as unknown }));
vi.mock("@/lib/plan-draft", async (orig) => ({ ...(await orig<typeof import("@/lib/plan-draft")>()), useDraft: () => ({ data: m.data, status: "ok", reload: () => {} }) }));
vi.mock("@/lib/plan-writes", async (orig) => ({ ...(await orig<typeof import("@/lib/plan-writes")>()), usePlanWrite: () => m.write, refusalOf: (e: unknown) => e }));
vi.mock("@/lib/roster", async (orig) => ({ ...(await orig<typeof import("@/lib/roster")>()), useRoster: () => [] }));
vi.mock("@/lib/people", () => {
  const people = { isTraveler: true, readOnly: false, online: true, myId: "u-1", viewer: { admin: true } } satisfies PeopleData;
  return { usePeople: () => people, useOptionalPeople: () => people } satisfies PeopleMock;
});
const inPlace = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => name === "day-in-place" && inPlace.value }));
const { RowEditor } = await import("./RowEditor");
const { DocEditor } = await import("./DocEditor");
const { ListView } = await import("./ListView");

const stamps = { items: {}, days: {}, changesets: {}, pages: {}, notes: {}, "prep-tasks": {}, "prep-tips": {}, budget: {}, images: {}, aliases: {}, "retired-facts": {} };
beforeEach(() => {
  m.write.mockReset().mockResolvedValue({ queued: false });
  m.data = { source, stamps, budgetIds: source.budget.rows.map((_, i) => `b${i}`) };
});
afterEach(() => {
  cleanup();
  inPlace.value = false;
});

const form = (coll: string, key: string) => render(<MemoryRouter><RowEditor c={collectionOf(coll)!} rowKey={key} /></MemoryRouter>);
const box = (name: RegExp) => screen.getAllByLabelText(name)[0] as HTMLInputElement;
const type = (name: RegExp, value: string) => fireEvent.change(box(name), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
const sent = async () => {
  await waitFor(() => expect(m.write).toHaveBeenCalled());
  return m.write.mock.calls[0][0] as { key: string; row: Record<string, string>; data: Record<string, unknown> };
};

describe("the row forms", () => {
  it("a destination with no local name saves", async () => {
    const id = source.items.destinations.rows[0].id;
    m.data = { ...(m.data as object), source: { ...source, items: { ...source.items, destinations: { ...source.items.destinations, rows: source.items.destinations.rows.map((r) => ({ ...r, name_local: "" })) } } } };
    form("destinations", id);
    save();
    expect((await sent()).row.name_local).toBe("");
  });

  it("a city typed by its name is stored as the word the rows use, and the list offers that word", async () => {
    const dest = source.items.destinations.rows[1];
    const word = dest.id.replace(/^dest-/, "");
    form("restaurants", source.items.restaurants.rows[0].id);
    expect([...document.querySelectorAll("datalist option")].map((o) => o.getAttribute("value"))).toContain(word);
    type(/^City/, dest.name_en);
    save();
    expect((await sent()).row.city).toBe(word);
  });

  it("an existing row's name for links cannot be changed: that would make a second row", () => {
    form("prep-tasks", source.prepTasks.rows[0].id);
    const more = screen.getByText("More").closest("details")!;
    more.open = true;
    fireEvent(more, new Event("toggle"));
    expect((document.querySelector('[id$="-id"]') as HTMLInputElement).disabled).toBe(true);
    cleanup();
    const a = source.aliases.rows[0];
    if (!a) throw new Error("the fixture has no alias");
    form("aliases", `${a.id}/${a.alias}`);
    expect((document.querySelector('[id$="-alias"]') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/remove it and add a new one/)).toBeTruthy();
  });

  it("a budget line has its status to edit and no Reject", () => {
    form("budget", "b0");
    expect(screen.queryByRole("button", { name: /Reject/ })).toBeNull();
    expect(document.querySelector('[id$="-status"]')).not.toBeNull();
  });

  it("a new task is for everyone unless someone says otherwise", () => {
    form("prep-tasks", "");
    save();
    expect(document.querySelector('[id$="-who-err"]')).toBeNull();
    expect(document.querySelector('[id$="-title-err"]')).not.toBeNull();
  });
});

describe("a form asks for each fact once (roadmap E.9)", () => {
  const openMore = () => {
    for (const d of document.querySelectorAll("details")) {
      d.open = true;
      fireEvent(d, new Event("toggle"));
    }
  };
  const asks = (key: string) => document.querySelector(`[id$="-${key}"]`) !== null;

  it("a destination the days visit is not asked its order, dates or nights; one no day visits is, under More", async () => {
    const chosen = source.items.destinations.rows.find((r) => r.status === "chosen")!;
    form("destinations", chosen.id);
    openMore();
    for (const k of ["order", "arrive", "depart", "nights"]) expect(asks(k), k).toBe(false);
    save();
    expect((await sent()).row).toMatchObject({ arrive: chosen.arrive, nights: chosen.nights });
    cleanup();
    form("destinations", "");
    expect(asks("arrive")).toBe(false);
    openMore();
    expect(asks("arrive")).toBe(true);
  });

  it("a chosen destination no day is at yet is asked only its place in the order: dates typed here would be dropped", () => {
    const row = { ...source.items.destinations.rows.find((r) => r.status === "chosen")!, id: "dest-nowhere", name_en: "Nowhere", arrive: "", depart: "", nights: "" };
    m.data = { ...(m.data as object), source: { ...source, items: { ...source.items, destinations: { ...source.items.destinations, rows: [...source.items.destinations.rows, row] } } } };
    form("destinations", row.id);
    openMore();
    expect(["order", "arrive", "depart", "nights"].filter(asks)).toEqual(["order"]);
  });

  it("after a conflict, Keep mine keeps what someone else changed in a field the form does not ask for", async () => {
    const row = source.items.restaurants.rows[0];
    form("restaurants", row.id);
    m.write.mockRejectedValueOnce({ status: 409, problems: [], message: "", current: { data: { ...row, source: "their-source" }, updated_at: "2027-01-01T00:00:00Z" } });
    save();
    fireEvent.click(await screen.findByRole("button", { name: /^Save mine over theirs/ }));
    await vi.waitFor(() => expect(m.write).toHaveBeenCalledTimes(2));
    expect(m.write.mock.lastCall![0]).toMatchObject({ base: "2027-01-01T00:00:00Z", row: { source: "their-source", name_en: row.name_en } });
  });

  it.each(["Save mine over theirs", "Use theirs"])("a day's conflict, %s: the weather someone else wrote stays, and the stops are compared", async (choice) => {
    const day = { name: "2027-02-10.md", data: { ...source.days.find((d) => d.name === "2027-02-10.md")!.data, weather: "Mild" }, body: "" };
    m.data = { ...(m.data as object), source: { ...source, days: [day] } };
    m.write.mockRejectedValueOnce({ status: 409, problems: [], message: "", current: { data: { ...day.data, weather: "Storms", stops: [{ title: "Their stop", time: "09:00" }] }, body: "", updated_at: "x" } });
    render(<MemoryRouter><DocEditor kind="days" docKey="2027-02-10" /></MemoryRouter>);
    save();
    const pick = await screen.findByRole("button", { name: new RegExp(`^${choice}`) });
    expect(screen.getByText(/Their stop/)).toBeTruthy();
    fireEvent.click(pick);
    if (choice === "Use theirs") save();
    await vi.waitFor(() => expect(m.write).toHaveBeenCalledTimes(2));
    const { data } = m.write.mock.lastCall![0] as { data: { weather: string; stops: { title: string }[] } };
    expect(data.weather).toBe("Storms");
    expect(data.stops.map((s) => s.title).includes("Their stop")).toBe(choice === "Use theirs");
  });

  it("who added a row and when is still stored for a new one, and not asked", async () => {
    form("restaurants", "");
    openMore();
    for (const k of ["suggested_by", "added_on", "source", "decided_on"]) expect(asks(k), k).toBe(false);
    type(/^Name/, "The corner table");
    fireEvent.change(document.querySelector('[id$="-city"]')!, { target: { value: "lisbon" } });
    fireEvent.change(document.querySelector('[id$="-tier"]')!, { target: { value: "local" } });
    save();
    expect((await sent()).row).toMatchObject({ name_en: "The corner table", suggested_by: "u-1", added_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it("a day asks for its title, city and stops; the rest is under More, what nothing shows is not asked, and all of it is kept", async () => {
    const day = { name: "2027-02-10.md", data: { ...source.days.find((d) => d.name === "2027-02-10.md")!.data, summary: "A slow day", weather: "Mild", hero: "x" }, body: "By the river." };
    m.data = { ...(m.data as object), source: { ...source, days: [day] } };
    render(<MemoryRouter><DocEditor kind="days" docKey="2027-02-10" /></MemoryRouter>);
    expect(["title", "city"].every(asks)).toBe(true);
    // The photo heads the day's page, so it can be taken away here.
    for (const k of ["summary", "status", "overnight", "hero", "body"]) expect(asks(k), k).toBe(false);
    openMore();
    for (const k of ["summary", "status", "overnight", "hero", "body"]) expect(asks(k), k).toBe(true);
    expect(asks("weather")).toBe(false);
    expect(screen.queryByText(/may still say the old plan/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /^Remove/ })[0]);
    expect(screen.getByText(/may still say the old plan/)).toBeTruthy();
    save();
    expect(await sent()).toMatchObject({ body: "By the river.", data: { summary: "A slow day", weather: "Mild", hero: "x" } });
  });
});

describe("a day's form", () => {
  it("a stop that already said something wrong does not hold up saving another field (it was judged when it was written)", async () => {
    const was = source.days[0];
    const day = { ...was, data: { ...was.data, stops: [{ title: "Old stop", link: "not a link" }, { title: "Lunch" }] } };
    m.data = { ...(m.data as object), source: { ...source, days: [day] } };
    render(<MemoryRouter><DocEditor kind="days" docKey={day.name.replace(/\.md$/, "")} /></MemoryRouter>);
    fireEvent.click(document.querySelector("li button[aria-expanded]")!);
    fireEvent.change(document.querySelector('[id$="-0-title"]')!, { target: { value: "Same stop, new name" } });
    save();
    expect((await sent()).data.stops).toMatchObject([{ title: "Same stop, new name", link: "not a link" }, { title: "Lunch" }]);
  });

  it("where a day is changed on the day itself, the form asks only for the rest and keeps the title, summary and stops", async () => {
    inPlace.value = true;
    const was = source.days[0];
    m.data = { ...(m.data as object), source: { ...source, days: [{ ...was, data: { ...was.data, summary: "A slow day" } }] } };
    render(<MemoryRouter><DocEditor kind="days" docKey={was.name.replace(/\.md$/, "")} /></MemoryRouter>);
    for (const k of ["title", "summary", "0-title"]) expect(document.querySelector(`[id$="-${k}"]`), k).toBeNull();
    expect(screen.getByRole("link", { name: "Open the day" }).getAttribute("href")).toBe(`/itinerary/${was.name.replace(/\.md$/, "")}`);
    save();
    expect((await sent()).data).toMatchObject({ title: was.data.title, summary: "A slow day", stops: was.data.stops });
  });

  it("the short form keeps the stops someone else saved meanwhile, whoever's values are chosen", async () => {
    inPlace.value = true;
    const day = source.days.find((d) => d.name === "2027-02-10.md")!;
    m.data = { ...(m.data as object), source: { ...source, days: [day] } };
    m.write.mockRejectedValueOnce({ status: 409, problems: [], message: "", current: { data: { ...day.data, stops: [{ title: "Their stop", time: "09:00" }] }, body: "", updated_at: "x" } });
    render(<MemoryRouter><DocEditor kind="days" docKey="2027-02-10" /></MemoryRouter>);
    save();
    fireEvent.click(await screen.findByRole("button", { name: /^Save mine over theirs/ }));
    await vi.waitFor(() => expect(m.write).toHaveBeenCalledTimes(2));
    expect(m.write.mock.lastCall![0].data.stops).toEqual([{ title: "Their stop", time: "09:00" }]);
  });

  it("opened from the Check's link, the form is whole: a stop's mistake can be put right", () => {
    inPlace.value = true;
    render(<MemoryRouter initialEntries={[{ pathname: "/", state: { whole: true } }]}><DocEditor kind="days" docKey={source.days[0].name.replace(/\.md$/, "")} /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Stops" })).toBeTruthy();
    expect(document.querySelector('[id$="-title"]')).not.toBeNull();
  });

  it("the list of days opens each day's page, and its details beside it, for a day that is only in the draft too", () => {
    inPlace.value = true;
    render(<MemoryRouter><ListView c={collectionOf("days")!} /></MemoryRouter>);
    const date = source.days[0].name.replace(/\.md$/, "");
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toContain(`/itinerary/${date}`);
    expect(screen.getAllByRole("link", { name: /^Details: / })[0].getAttribute("href")).toContain(date);
  });

  it("an impossible time is refused in plain words, before anything is sent", () => {
    const name = source.days[0].name.replace(/\.md$/, "");
    render(<MemoryRouter><DocEditor kind="days" docKey={name} /></MemoryRouter>);
    fireEvent.click(document.querySelector("li button[aria-expanded]")!);
    fireEvent.change(document.querySelector('[id$="-0-time"]')!, { target: { value: "25:99" } });
    save();
    expect(document.body.textContent).toContain("Write a time like 18:30");
    expect(m.write).not.toHaveBeenCalled();
  });
});

describe("a proposal's form", () => {
  it('"Use theirs" takes their options too', async () => {
    const doc = { data: { id: "cs-x", title: "Which way", date: "2027-01-02", proposed_by: "u-1", affects: ["x"], options: [{ id: "a", title: "Mine", affects: [] }] }, body: "" };
    m.data = { ...(m.data as object), source: { ...source, changesets: [{ name: "cs-x.md", ...doc }] } };
    m.write.mockRejectedValueOnce({ status: 409, problems: [], message: "", current: { data: { ...doc.data, options: [{ id: "a", title: "Theirs", affects: [] }] }, body: "", updated_at: "x" } });
    render(<MemoryRouter><DocEditor kind="changesets" docKey="cs-x" /></MemoryRouter>);
    save();
    fireEvent.click(await screen.findByRole("button", { name: /^Use theirs/ }));
    expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("Theirs");
  });
});
