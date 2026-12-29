// @vitest-environment jsdom
/** The catalogue admin screen's data flow (roadmap 3.16): list, search, edit, detach a photo, delete, and the gate. The Worker is a stand-in `fetch`. */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { PortalTrips } from "@/shared/portal";
import { PortalData, portalRoutes } from "./PortalApp";

const admin: PortalTrips = { email: "me@example.com", trips: [], grants: [{ grant: "platform.admin", max_trips: null }] };
const PIER = { id: "cp-aaaaaaaaaa", kind: "restaurant", name_en: "Pier Fish Shack", lat: 38.6, lng: -8.3, locality: "Lisbon", photo: null };
const MILL = { id: "cp-bbbbbbbbbb", kind: "sight", name_en: "Old Mill", lat: 38.7, lng: -8.4, photo: { file: "0123456789ab" } };
const RECORD = { file: "0123456789ab", credit: "Photo: Jane Doe", permission: "open-license", license: "CC BY 4.0", checked_on: "2026-11-24", source_url: "https://example.test/p" };

function fakeServer(init = [PIER, MILL]) {
  let places = [...init];
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, req) => {
    const url = String(input);
    const method = req?.method ?? "GET";
    const body = req?.body ? JSON.parse(String(req.body)) : undefined;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const one = /^\/api\/admin\/catalogue\/places\/([^/?]+)$/.exec(url);
    const photo = /^\/api\/admin\/catalogue\/places\/([^/?]+)\/photos\/([^/?]+)$/.exec(url);
    if (url.startsWith("/api/admin/catalogue/places?") && method === "GET") {
      const q = new URL(url, "http://x").searchParams.get("q")?.toLowerCase() ?? "";
      return json({ places: places.filter((p) => p.name_en.toLowerCase().includes(q)) });
    }
    if (one && method === "GET") return json({ place: places.find((p) => p.id === one[1]), photos: one[1] === MILL.id ? [RECORD] : [] });
    if (one && method === "PUT") {
      places = places.map((p) => (p.id === one[1] ? { ...p, ...body } : p));
      return json({ place: { id: one[1], ...body } });
    }
    if (one && method === "DELETE") {
      places = places.filter((p) => p.id !== one[1]);
      return json({ ok: true });
    }
    if (photo && method === "DELETE") return json({ ok: true });
    if (/^\/api\/admin\/catalogue\/photos\/[^/?]+$/.test(url) && method === "PUT") return json({ photo: body });
    return json({ error: "not stubbed" }, 404);
  });
  return calls;
}

function show(d: PortalTrips) {
  const router = createMemoryRouter(portalRoutes, { initialEntries: ["/admin/catalogue"] });
  return render(
    <PortalData load={async () => d}>
      <RouterProvider router={router} />
    </PortalData>,
  );
}

beforeEach(() => {
  document.documentElement.lang = "en";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the catalogue admin screen", () => {
  it("is closed to an account without platform.admin and makes no catalogue call", async () => {
    const calls = fakeServer();
    show({ ...admin, grants: [{ grant: "trips.create", max_trips: null }] });
    expect(await screen.findByText("Only a platform admin can do that.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith("/api/admin/"))).toEqual([]);
  });

  it("lists the places, then searches by name through the admin route", async () => {
    const calls = fakeServer();
    show(admin);
    expect(await screen.findByText("Pier Fish Shack")).toBeInTheDocument();
    expect(screen.getByText("Old Mill")).toBeInTheDocument();
    expect(screen.getByText("2 places")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search by name or town"), { target: { value: "mill" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(screen.queryByText("Pier Fish Shack")).toBeNull());
    expect(screen.getByText("1 place")).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes("q=mill"))).toBe(true);
  });

  it("edits a place: refuses a bad latitude before sending, then saves and shows the new name in the list", async () => {
    const calls = fakeServer();
    show(admin);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Pier Fish Shack" }));
    const name = await screen.findByLabelText("Name");
    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "99" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Latitude is a number from -90 to 90.")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    fireEvent.change(screen.getByLabelText("Latitude"), { target: { value: "38.6" } });
    fireEvent.change(name, { target: { value: "Pier Fish House" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved.")).toBeInTheDocument();
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.url).toBe("/api/admin/catalogue/places/cp-aaaaaaaaaa");
    expect(put?.body).toMatchObject({ name_en: "Pier Fish House", kind: "restaurant", lat: 38.6, lng: -8.3 });
    expect(screen.getAllByText("Pier Fish House").length).toBeGreaterThan(0);
  });

  it("shows a photo's permission record and detaches it only after a confirmation", async () => {
    const calls = fakeServer();
    show(admin);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Old Mill" }));
    const photos = await screen.findByRole("region", { name: "Photos" });
    expect(await within(photos).findByText("Photo: Jane Doe")).toBeInTheDocument();
    expect(photos).toHaveTextContent("Open licence");
    expect(photos).toHaveTextContent("Checked 2026-11-24");
    fireEvent.click(within(photos).getByRole("button", { name: "Detach photo 0123456789ab" }));
    expect(calls.filter((c) => c.method === "DELETE")).toEqual([]);
    fireEvent.click(within(photos).getByRole("button", { name: "Detach" }));
    expect(await screen.findByText("Photo detached.")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/admin/catalogue/places/cp-bbbbbbbbbb/photos/0123456789ab");
    expect(within(photos).getByText("No photo is recorded for this place.")).toBeInTheDocument();
  });

  it("edits a photo's record: the shared schema refuses an incomplete one before sending, then the saved record shows in the list", async () => {
    const calls = fakeServer();
    show(admin);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Old Mill" }));
    const photos = await screen.findByRole("region", { name: "Photos" });
    fireEvent.click(await within(photos).findByRole("button", { name: "Edit the record of photo 0123456789ab" }));
    const form = within(photos).getByRole("form", { name: "Edit the record of photo 0123456789ab" });
    // The record on the screen is an open licence with no licence link, author, evidence or change note: the schema says what is missing.
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect((await within(form).findAllByRole("alert")).length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    for (const [label, value] of [["Licence link", "https://example.test/licence"], ["Author", "Jane Doe"], ["Where permission was checked", "the page's licence line"], ["What was changed", "resized"], ["Credit line", "Photo: Jane Q. Doe"]])
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Photo record saved.")).toBeInTheDocument();
    const put = calls.find((c) => c.method === "PUT" && c.url.includes("/photos/"));
    expect(put?.url).toBe("/api/admin/catalogue/photos/0123456789ab");
    expect(put?.body).toMatchObject({ file: "0123456789ab", permission: "open-license", credit: "Photo: Jane Q. Doe", creator: "Jane Doe", license_url: "https://example.test/licence" });
    expect(await within(photos).findByText("Photo: Jane Q. Doe")).toBeInTheDocument();
    expect(within(photos).queryByRole("form")).toBeNull();
  });

  it("deletes a place only after a confirmation, and drops it from the list", async () => {
    const calls = fakeServer();
    show(admin);
    fireEvent.click(await screen.findByRole("button", { name: "Edit Old Mill" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete place" }));
    expect(calls.filter((c) => c.method === "DELETE")).toEqual([]);
    const group = screen.getByRole("group", { name: "Delete Old Mill?" });
    fireEvent.click(within(group).getByRole("button", { name: "Delete place" }));
    expect(await screen.findByText("Place deleted.")).toBeInTheDocument();
    expect(screen.queryByText("Old Mill")).toBeNull();
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/admin/catalogue/places/cp-bbbbbbbbbb");
  });

  it("speaks Spanish when the page does", async () => {
    document.documentElement.lang = "es-MX";
    fakeServer();
    show(admin);
    expect(await screen.findByRole("heading", { name: "Catálogo de lugares" })).toBeInTheDocument();
    expect(await screen.findByText("2 lugares")).toBeInTheDocument();
  });
});
