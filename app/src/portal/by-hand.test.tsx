// @vitest-environment jsdom
/** Roadmap G.9: where the host runs no assistant (`by_hand`), starting a trip promises no outline and no help with the planning. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byHand } from "@/i18n/en/byHand";
import { byHand as byHandEs } from "@/i18n/es-MX/byHand";
import { newtrip as ntEs } from "@/i18n/es-MX/newtrip";
import { newtrip as nt } from "@/i18n/en/newtrip";
import { profile as p } from "@/i18n/en/profile";
import type { NewTripSetup, PortalTrips } from "@/shared/portal";
import { createMemoryRouter, RouterProvider } from "react-router";

const server = vi.hoisted(() => ({ byHand: false, choice: false, sent: [] as unknown[], /** What the trip is stored with, when an earlier request already made it. */ storedOff: undefined as boolean | undefined }));
const setup = (): NewTripSetup => ({ looks: [], parent: "example.test", rateCurrencies: null, by_hand: server.byHand, assistant_choice: server.choice });
const made = { id: "t1", name: "Coast trip", hostname: "coast.example.test", url: "https://coast.example.test", status: "live", invited: [], notInvited: [] };
vi.mock("./api", async (orig) => {
  const real = await orig<typeof import("./api")>();
  return { ...real, portalApi: { ...real.portalApi, newTrip: async () => setup(), invitations: async () => ({ invitations: [] }), addressCheck: async () => ({ status: "free" }), createTrip: async (input: unknown) => (server.sent.push(input), { ...made, assistantOff: server.storedOff ?? (input as { assistantOff?: boolean }).assistantOff === true }) } };
});
import { PortalData, portalRoutes } from "./PortalApp";

beforeEach(() => {
  sessionStorage.clear();
  Object.assign(server, { byHand: false, choice: false, sent: [], storedOff: undefined });
});
afterEach(() => {
  cleanup();
  document.documentElement.lang = "";
});

/**
 * Walks the real form from its first step to the page after the trip is made, and returns everything it said. `words`: the form's
 * text in the page's language. `answer`: the label to pick on the first step, when the test chooses there.
 */
async function start(words: typeof nt = nt, answer?: string): Promise<string> {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const trips: PortalTrips = { email: "me@example.com", trips: [], grants: [{ grant: "trips.create", max_trips: null }] };
    render(
      <PortalData load={async () => trips}>
        <RouterProvider router={createMemoryRouter(portalRoutes, { initialEntries: ["/new"] })} />
      </PortalData>,
    );
    fireEvent.change(await screen.findByLabelText(words.name), { target: { value: "Coast trip" } });
    fireEvent.change(screen.getByLabelText(words.country), { target: { value: "Portugal" } });
    if (answer) fireEvent.click(screen.getByRole("radio", { name: answer }));
    const said: (string | null)[] = [];
    const heading = () => document.querySelector("form h2")?.firstChild?.textContent;
    for (let i = 0; i < 20 && heading() !== words.steps.review; i++) {
      if (heading() === words.steps.when) {
        fireEvent.change(screen.getByLabelText(words.start), { target: { value: "2027-05-01" } });
        fireEvent.change(screen.getByLabelText(words.end), { target: { value: "2027-05-05" } });
      }
      if (heading() === words.steps.address) await act(async () => void (await vi.advanceTimersByTimeAsync(600)));
      said.push(document.body.textContent);
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: words.next })));
    }
    expect(heading()).toBe(words.steps.review);
    said.push(document.body.textContent); // the review itself
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: words.create })));
    await screen.findByText(words.next2);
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

  const WORDS = [
    { lang: "en", words: nt, hand: byHand, ask: "Should Robotita help plan this trip?", yes: "Yes, with Robotita", no: "No, we'll plan it by hand", review: "Planning help" },
    { lang: "es-MX", words: ntEs, hand: byHandEs, ask: "¿Quieres que Robotita ayude a planear este viaje?", yes: "Sí, con Robotita", no: "No, lo planeamos a mano", review: "Ayuda para planear" },
  ];

  it.each(WORDS)("asks whether the assistant helps, and off promises none of its work ($lang)", async ({ lang, words, hand, ask, yes, no, review }) => {
    document.documentElement.lang = lang;
    server.choice = true;
    const off = await start(words, no);
    expect(off).toContain(ask);
    expect(off).toContain(`${review}: ${no}`);
    expect(off).toContain(hand.newTripNext);
    expect(off).not.toContain(words.next1);
    expect(off).toContain(hand.profile.resourcesLede);
    expect(server.sent).toMatchObject([{ assistantOff: true }]);
    cleanup();
    sessionStorage.clear();
    server.sent = [];
    // Left as it starts: on.
    const on = await start(words);
    expect(on).toContain(`${review}: ${yes}`);
    expect(on).toContain(words.next1);
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0]).not.toHaveProperty("assistantOff");
  });

  it("promises no outline when the trip was already made with it off, whatever this try says", async () => {
    Object.assign(server, { choice: true, storedOff: true });
    const said = await start();
    expect(said).toContain(byHand.newTripNext);
    expect(said).not.toContain(nt.next1);
  });

  it("does not ask where the choice is not offered", async () => {
    expect(await start()).not.toContain("Should Robotita help plan this trip?");
    expect(server.sent[0]).not.toHaveProperty("assistantOff");
  });
});
