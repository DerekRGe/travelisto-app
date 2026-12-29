// @vitest-environment jsdom
/** The Explore quick add: one form, the kind chosen in it, a map link that plots the item and never blocks saving. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openQuickAdd, QuickAddButton, QuickAddDialogHost } from "./QuickAdd";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

const h = vi.hoisted(() => ({
  write: vi.fn(),
  api: vi.fn(),
  success: vi.fn(),
  readOnly: false,
  online: true,
  status: "ready" as "ready" | "loading" | "error",
  /** The plan the person is shown (Explore): its hand-added options included. */
  shown: { restaurants: [] as { id: string }[], hotels: [], experiences: [], shopping: [] },
}));
const dest = (id: string, name: string) => ({ id, name_en: name, status: "chosen" });
const source = { items: Object.fromEntries(["destinations", "hotels", "restaurants", "shopping", "experiences", "transport", "places"].map((k) => [k, { rows: k === "destinations" ? [dest("dest-lisbon", "Lisbon"), dest("dest-sintra", "Sintra")] : [] }])) };

vi.mock("@/lib/plan-draft", () => ({ useDraft: () => ({ data: h.status === "ready" ? { source, version: 1, unpublished: 0, stamps: {}, budgetIds: [] } : undefined, status: h.status, reload: () => {} }) }));
vi.mock("@/lib/plan-writes", () => ({ usePlanWrite: () => h.write, refusalOf: () => null }));
// `readOnly` is read when it is asked, as the form's save asks it again.
vi.mock("@/lib/people", () => ({
  usePeople: () => ({
    get readOnly() {
      return h.readOnly;
    },
    online: h.online,
    myId: "acct-1",
  } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: h.shown } satisfies ContentResult) } satisfies ContentMock));
vi.mock("@/lib/people-api", () => ({ api: (...a: unknown[]) => h.api(...a) }));
vi.mock("@/lib/toast", () => ({ toast: { success: (m: string) => h.success(m), error: vi.fn() } }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
beforeEach(() => {
  h.write.mockReset().mockResolvedValue({ queued: false });
  h.api.mockReset();
  h.success.mockReset();
  h.readOnly = false;
  h.online = true;
  h.status = "ready";
  h.shown.restaurants = [];
});
afterEach(cleanup);

const open = (collection?: "hotels" | "restaurants" | "experiences" | "shopping") => {
  render(
    <MemoryRouter>
      <QuickAddButton collection={collection} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add to Explore" }));
};
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const fill = (name: string, link = "", city = "lisbon") => {
  fireEvent.change(field("Name"), { target: { value: name } });
  fireEvent.change(field("City"), { target: { value: city } });
  if (link) fireEvent.change(field("Map link (optional)"), { target: { value: link } });
};
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Add" }));
const written = () => h.write.mock.calls[0][0] as { type: string; coll: string; key: string; row: Record<string, string> };

describe("the shared form host", () => {
  it("a slow save that finishes after a newer form was opened does not close the newer form", async () => {
    let finish!: (v: { queued: boolean }) => void;
    h.write.mockReturnValueOnce(new Promise((r) => (finish = r)));
    render(
      <MemoryRouter>
        <QuickAddDialogHost />
      </MemoryRouter>,
    );
    act(() => openQuickAdd());
    fill("Slow noodles");
    submit();
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    act(() => openQuickAdd()); // a newer request while the first save is pending
    fireEvent.change(field("Name"), { target: { value: "Typed afterwards" } });
    await act(async () => finish({ queued: false }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(field("Name").value).toBe("Typed afterwards");
  });

  it("opens nothing for someone who cannot write, and does not keep the request for later", () => {
    h.readOnly = true;
    const host = (
      <MemoryRouter>
        <QuickAddDialogHost />
      </MemoryRouter>
    );
    const { rerender } = render(host);
    act(() => openQuickAdd());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
    // The right to write comes back: the old request does not open a form by itself.
    h.readOnly = false;
    rerender(host);
    expect(screen.queryByLabelText("Name")).toBeNull();
    act(() => openQuickAdd());
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });

  it("a form left open when the right to write is lost writes nothing", async () => {
    render(
      <MemoryRouter>
        <QuickAddDialogHost />
      </MemoryRouter>,
    );
    act(() => openQuickAdd());
    fill("Corner Noodles");
    h.readOnly = true; // lost with the form on screen, before anything drew again
    fireEvent.submit(field("Name").closest("form") as HTMLFormElement);
    await Promise.resolve();
    expect(h.write).not.toHaveBeenCalled();
    expect(h.api).not.toHaveBeenCalled();
  });
});

describe("QuickAdd", () => {
  it("is not offered to someone who cannot write", () => {
    h.readOnly = true;
    render(<QuickAddButton />);
    expect(screen.queryByRole("button", { name: "Add to Explore" })).toBeNull();
  });

  it("offers every Explore kind by its page's name, and starts on the page it was opened from", () => {
    open("shopping");
    const type = field("What is it?") as unknown as HTMLSelectElement;
    expect([...type.options].map((o) => o.textContent)).toEqual(["Food", "Hotels", "Experiences and Events", "Shopping"]);
    expect(type.value).toBe("shopping");
  });

  it("asks for a name and a city before anything is written", () => {
    open("restaurants");
    submit();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual(["Write a name first.", "Choose a city first."]);
    expect(h.write).not.toHaveBeenCalled();
  });

  it("writes one draft row with the pin read from a Google link, without calling the Worker", async () => {
    open("experiences");
    fill("Night market walk", "https://www.google.com/maps/place/X/@41.4,2.1,17z/data=!3d41.4037!4d2.1745");
    expect(screen.getByText("Found the spot. It will be on the map.")).toBeTruthy();
    submit();
    await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    expect(written()).toMatchObject({ type: "put", coll: "experiences", key: "night-market-walk" });
    expect(written().row).toMatchObject({ status: "suggested", suggested_by: "acct-1", city: "lisbon", name_en: "Night market walk", kind: "activity", lat: "41.4037", lng: "2.1745" });
    expect(h.api).not.toHaveBeenCalled();
    await waitFor(() => expect(h.success).toHaveBeenCalledWith("Added, and placed on the map. Everyone can see it in Explore now. Its details will follow."));
  });

  it("asks the Worker to follow a short link and plots what comes back", async () => {
    h.api.mockResolvedValue({ ok: true, lat: 35.1, lng: 139.2, from: "google", resolved: true });
    open("hotels");
    fill("Harbour Inn", "https://maps.app.goo.gl/abc123");
    submit();
    await waitFor(() => expect(h.write).toHaveBeenCalled());
    expect(h.api).toHaveBeenCalledWith("POST", "/api/map-link", { link: "https://maps.app.goo.gl/abc123" });
    expect(written().coll).toBe("hotels");
    expect(written().row).toMatchObject({ lat: "35.1", lng: "139.2", source_url: "https://maps.app.goo.gl/abc123" });
  });

  it("still saves, and says so plainly, when the link has no spot (or the Worker is unreachable)", async () => {
    h.api.mockRejectedValue(new Error("offline"));
    open("restaurants");
    fill("Corner Noodles", "https://maps.app.goo.gl/dead");
    submit();
    await waitFor(() => expect(h.write).toHaveBeenCalled());
    expect(written().row.lat).toBeUndefined();
    expect(written().row.source_url).toBe("https://maps.app.goo.gl/dead");
    await waitFor(() => expect(h.success).toHaveBeenCalledWith("Added. Everyone can see it in Explore now, but we could not find a spot in that link, so it is not on the map yet."));
  });

  it("saves with no map link at all", async () => {
    open("restaurants");
    fill("Plain Cafe");
    submit();
    await waitFor(() => expect(h.write).toHaveBeenCalled());
    expect(written().row.lat).toBeUndefined();
    await waitFor(() => expect(h.success).toHaveBeenCalledWith("Added. Everyone can see it in Explore now. Its details will follow."));
  });

  it("says it is kept on the phone when offline", async () => {
    h.write.mockResolvedValue({ queued: true });
    open("restaurants");
    fill("Plain Cafe");
    submit();
    await waitFor(() => expect(h.success).toHaveBeenCalledWith("Saved on this phone. It sends when you're back online."));
  });

  it("points out a name the city already has, offers to open it, and still lets the person add theirs", async () => {
    const rows = source.items.restaurants.rows as unknown as Record<string, string>[];
    rows.push({ id: "corner-noodles", name_en: "Corner Noodles", city: "lisbon", status: "suggested" });
    h.shown.restaurants = [{ id: "corner-noodles" }];
    try {
      open("restaurants");
      fill("corner noodles");
      expect(screen.getByRole("status").textContent).toContain("Corner Noodles is already in Explore for this city.");
      expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe("/food#corner-noodles");
      // Another city has no such place: nothing to point out.
      fireEvent.change(field("City"), { target: { value: "sintra" } });
      expect(screen.queryByRole("status")).toBeNull();
      fireEvent.change(field("City"), { target: { value: "lisbon" } });
      fireEvent.click(screen.getByRole("button", { name: "Add anyway" }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      expect(written().key).toBe("corner-noodles-2");
    } finally {
      rows.length = 0;
    }
  });

  it("a match that is only in the draft is said to be there, with nothing to open: the link would lead nowhere", async () => {
    const rows = source.items.restaurants.rows as unknown as Record<string, string>[];
    // Someone's unpublished edit: in the draft the form reads, not in the plan this person is shown.
    rows.push({ id: "corner-noodles", name_en: "Corner Noodles", city: "lisbon", status: "suggested" });
    try {
      open("restaurants");
      fill("corner noodles");
      expect(screen.getByRole("status").textContent).toBe("Corner Noodles is already in the plan for this city, in a change that is not published yet, so it is not in Explore to open.");
      expect(screen.queryByRole("link", { name: "Open it" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Add anyway" }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
    } finally {
      rows.length = 0;
    }
  });

  it("Open it does nothing while a save is on its way: the form stays to show what the save answers", async () => {
    const rows = source.items.restaurants.rows as unknown as Record<string, string>[];
    rows.push({ id: "corner-noodles", name_en: "Corner Noodles", city: "lisbon", status: "suggested" });
    h.shown.restaurants = [{ id: "corner-noodles" }];
    let finish!: (v: { queued: boolean }) => void;
    h.write.mockReturnValueOnce(new Promise((r) => (finish = r)));
    try {
      open("restaurants");
      fill("corner noodles");
      fireEvent.click(screen.getByRole("button", { name: "Add anyway" }));
      await waitFor(() => expect(h.write).toHaveBeenCalledTimes(1));
      const link = screen.getByRole("link", { name: "Open it" });
      expect(link.getAttribute("aria-disabled")).toBe("true");
      expect(link.getAttribute("tabindex")).toBe("-1");
      fireEvent.click(link);
      expect(field("Name").value).toBe("corner noodles"); // the form is still there
      await act(async () => finish({ queued: false }));
      await waitFor(() => expect(h.success).toHaveBeenCalled());
    } finally {
      rows.length = 0;
    }
  });
});
