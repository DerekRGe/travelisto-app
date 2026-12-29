// @vitest-environment jsdom
/** The help page in the portal (roadmap U.6): readable with nobody signed in, in both languages, with the app's own names and a Back link. */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { PortalTrips } from "@/shared/portal";
import { PortalData, portalRoutes } from "./PortalApp";
import { tabName } from "./help-guide";
import { TAB_KEYS } from "./help-guide";

const signedOut = async (): Promise<PortalTrips> => {
  throw new Error("401");
};
const signedIn = async (): Promise<PortalTrips> => ({ email: "me@example.com", trips: [], grants: [] });

function show(load: () => Promise<PortalTrips>) {
  const router = createMemoryRouter(portalRoutes, { initialEntries: ["/help"] });
  return render(
    <PortalData load={load}>
      <RouterProvider router={router} />
    </PortalData>,
  );
}

afterEach(() => {
  cleanup();
  document.documentElement.lang = "en";
});

describe("the help page", () => {
  it("opens with nobody signed in: its sections, each phone tab by the app's own name, and a Back link to sign in", async () => {
    document.documentElement.lang = "en";
    show(signedOut);
    expect(await screen.findByRole("heading", { level: 1, name: "How Travelisto works" })).toBeInTheDocument();
    for (const name of ["Signing in", "Keep it on your phone", "Your trips", "Finding your way round a trip", "Sending feedback"]) expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    for (const key of TAB_KEYS) expect(screen.getAllByText(tabName(key, "en"), { exact: false }).length, key).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /Sign in/ }).map((a) => a.getAttribute("href"))).toEqual(["/", "/"]); // Back, and the one in the feedback section
    // Nothing of the trips page, and no account menu.
    expect(screen.queryByText("My trips", { selector: "[role=tab]" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Account/ })).toBeNull();
    // Where a trip's documents are (roadmap F.7): on Home, in More and in the sidebar, and never for followers.
    const around = screen.getByRole("heading", { level: 2, name: "Finding your way round a trip" }).closest("section")!;
    expect(within(around).getByText(/^Documents holds the PDFs the group prepared/)).toHaveTextContent("on Home, in More on a phone and in the sidebar on a computer");
    expect(within(around).getByText(/^At the top, always: Home and Days, then Documents until the trip is over\./)).toBeInTheDocument();
  });

  it("signed in: Back goes to the trips page, and the account menu is there", async () => {
    show(signedIn);
    expect(await screen.findByRole("heading", { level: 1, name: "How Travelisto works" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Account/ })).toBeInTheDocument();
    // (the contents list has a link of the same name to the page's own Your trips section: this one goes to the page above)
    expect(screen.getAllByRole("link", { name: "Your trips" }).map((a) => a.getAttribute("href"))).toContain("/");
  });

  it("reads in Spanish when the page is Spanish, with the Spanish tab names", async () => {
    document.documentElement.lang = "es-MX";
    show(signedOut);
    expect(await screen.findByRole("heading", { level: 1, name: "Cómo funciona Travelisto" })).toBeInTheDocument();
    const around = screen.getByRole("heading", { level: 2, name: "Cómo moverte por un viaje" }).closest("section")!;
    for (const name of ["Inicio", "Días", "Preparativos", "Mapa", "Gastos", "Más"]) expect(within(around).getAllByText(name, { exact: false }).length, name).toBeGreaterThan(0);
    expect(within(around).getByText(/^En Documentos están los PDF que preparó el grupo/)).toBeInTheDocument();
  });
});
