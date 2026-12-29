// @vitest-environment jsdom
/**
 * O.11: the admin page's feature switches. A switch response carries the switches only: it is merged into the page as it is when it
 * arrives, so a settings save that landed first is kept, and the change list is read again so the change shows.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { admin as adminEn } from "@/i18n/en/admin";
import type { AdminTripDetail, AdminTripSwitch } from "@/shared/portal";
import { TripAdmin } from "./AdminTripPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const mode = { tile: "#fff", glyph: "#000", paper: "#fff", ink: "#000", accent: "#00f" };
const sw = (early: boolean): AdminTripSwitch => ({ name: "new-map", what: "A new route map", release: "99.0", released: false, early, on: early });
const detail = (name: string, early: boolean, changes: AdminTripDetail["changes"] = []): AdminTripDetail => ({
  id: "t-1",
  hostname: "t-1.test",
  url: "https://t-1.test/",
  status: "live",
  address_note: null,
  settings: { name, shortName: "Test", dates: { start: "2027-01-25", end: "2027-02-03" }, timeZone: "Europe/Lisbon", currency: { code: "EUR", symbol: "€" }, languages: ["en"] },
  look: { hero: "none", light: mode, dark: mode } as AdminTripDetail["look"],
  theme_id: null,
  members: [],
  changes,
  life: "active",
  archived_at: null,
  archive_after_days: null,
  archive_default_days: 30,
  archive_due: null,
  deletion: null,
  switches: [sw(early)],
});
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });

describe("the admin page's feature switches (O.11)", () => {
  it("a switch response resolving after a settings save keeps the saved settings, and the change list is read again", async () => {
    let releaseSwitch: () => void = () => {};
    const switchGate = new Promise<void>((r) => (releaseSwitch = r));
    let reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, req) => {
      const url = String(input);
      const method = req?.method ?? "GET";
      if (url.endsWith("/switches/new-map") && method === "PUT") {
        await switchGate; // resolves last
        return json({ switches: [sw(true)] });
      }
      if (url.endsWith("/settings") && method === "PATCH") return json(detail("Renamed Trip", false));
      if (url.endsWith("/currency-lock")) return json({ locked: false, held: [] });
      if (url.endsWith("/api/admin/trips/t-1")) {
        reads += 1;
        return json(reads === 1 ? detail("Old Name", false) : detail("Renamed Trip", true, [{ at: "2026-12-09T10:00:00Z", action: "switch_on", fields: ["new-map"] }]));
      }
      return json([]);
    });
    render(
      <MemoryRouter>
        <TripAdmin id="t-1" />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: adminEn.trip.switchTurnOn }));
    // The settings save lands while the switch request is still out.
    fireEvent.change(await screen.findByLabelText(adminEn.trip.name), { target: { value: "Renamed Trip" } });
    fireEvent.click(screen.getByRole("button", { name: adminEn.trip.save }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Renamed Trip"));
    releaseSwitch();
    await waitFor(() => expect(screen.getByRole("button", { name: adminEn.trip.switchTurnOff })).toBeInTheDocument());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Renamed Trip"); // not the name the page had when the click was made
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(document.body).toHaveTextContent("new-map"));
  });
});
