// @vitest-environment jsdom
/** Roadmap G.9: where the host runs no assistant (`by_hand`), starting a trip promises no outline and no help with the planning. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byHand } from "@/i18n/en/byHand";
import { newtrip as nt } from "@/i18n/en/newtrip";
import { profile as p } from "@/i18n/en/profile";
import type { NewTripSetup, PortalTrips } from "@/shared/portal";
import { createMemoryRouter, RouterProvider } from "react-router";

const server = vi.hoisted(() => ({ byHand: false }));
const setup = (): NewTripSetup => ({ looks: [], parent: "example.test", rateCurrencies: null, by_hand: server.byHand });
const made = { id: "t1", name: "Coast trip", hostname: "coast.example.test", url: "https://coast.example.test", status: "live", invited: [], notInvited: [] };
vi.mock("./api", async (orig) => {
  const real = await orig<typeof import("./api")>();
  return { ...real, portalApi: { ...real.portalApi, newTrip: async () => setup(), invitations: async () => ({ invitations: [] }), addressCheck: async () => ({ status: "free" }), createTrip: async () => made } };
});
import { PortalData, portalRoutes } from "./PortalApp";

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

/** Walks the real form from its first step to the page after the trip is made, and returns everything it said. */
async function start(): Promise<string> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const trips: PortalTrips = { email: "me@example.com", trips: [], grants: [{ grant: "trips.create", max_trips: null }] };
    render(
      <PortalData load={async () => trips}>
        <RouterProvider router={createMemoryRouter(portalRoutes, { initialEntries: ["/new"] })} />
      </PortalData>,
    );
    fireEvent.change(await screen.findByLabelText(nt.name), { target: { value: "Coast trip" } });
    fireEvent.change(screen.getByLabelText(nt.country), { target: { value: "Portugal" } });
    const said: (string | null)[] = [];
    const heading = () => document.querySelector("form h2")?.firstChild?.textContent;
    for (let i = 0; i < 20 && heading() !== nt.steps.review; i++) {
      if (heading() === nt.steps.when) {
        fireEvent.change(screen.getByLabelText(nt.start), { target: { value: "2027-05-01" } });
        fireEvent.change(screen.getByLabelText(nt.end), { target: { value: "2027-05-05" } });
      }
      if (heading() === nt.steps.address) await act(async () => void (await vi.advanceTimersByTimeAsync(600)));
      said.push(document.body.textContent);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: nt.next })));
    }
    expect(heading()).toBe(nt.steps.review);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: nt.create })));
    await screen.findByText(nt.next2);
    said.push(document.body.textContent);
    return said.join("\n");
  } finally {
    vi.useRealTimers();
  }
}

describe("starting a trip", () => {
  it("promises an outline and planning help only where an assistant runs", async () => {
    const promises = [nt.next1, p.notesHelp, p.resources.lede];
    const instead = [byHand.newTripNext, byHand.profile.notesHelp, byHand.profile.resourcesLede];
    server.byHand = false;
    const withOne = await start();
    for (const s of promises) expect(withOne).toContain(s);
    cleanup();
    sessionStorage.clear();
    server.byHand = true;
    const none = await start();
    for (const s of promises) expect(none).not.toContain(s);
    for (const s of instead) expect(none).toContain(s);
  });
});
