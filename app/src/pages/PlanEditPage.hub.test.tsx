// @vitest-environment jsdom
/**
 * D.7: Edit plan's hub. Its kinds are named in a traveler's words, each count says what it counts, a new trip is told where to begin, and the
 * one sentence about what approving does is the same string Approvals shows.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { emptyPlanSource } from "@/shared/plan/source";
import { installFixtureSettings } from "@/test/trip-settings";

const draft = vi.hoisted(() => ({ source: null as unknown, version: 1 as number | null, kickoffWaiting: false }));
vi.mock("@/lib/plan-draft", async (orig) => ({
  ...(await orig<typeof import("@/lib/plan-draft")>()),
  useDraft: () => ({ data: { version: draft.version, source: draft.source, budgetIds: [], stamps: undefined }, changes: 0, onPhone: 0, parked: 0, status: "ready", reload: () => {} }),
}));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null, usePeople: () => ({ viewer: { admin: true }, readOnly: false, online: true, me: { name: "Alex", admin: true }, state: { triage: { kickoff_waiting: draft.kickoffWaiting } } } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/components/FeatureScaffold", () => ({ FeatureScaffold: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/planedit/DraftBar", () => ({ DraftBar: () => null }));
vi.mock("@/components/planedit/PeopleNamesCard", () => ({ PeopleNamesCard: () => null }));

import PlanEditPage from "./PlanEditPage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

afterEach(() => {
  cleanup();
  draft.kickoffWaiting = false;
});
installFixtureSettings();

const hub = (rowsOf: Partial<Record<"restaurants" | "destinations", number>> = {}, version: number | null = 1) => {
  draft.version = version;
  const source = emptyPlanSource();
  for (const [kind, n] of Object.entries(rowsOf)) {
    const k = kind as "restaurants" | "destinations";
    source.items[k] = { ...source.items[k], present: true, rows: Array.from({ length: n }, (_, i) => ({ id: `${k}-${i}`, name_en: `${k} ${i}`, status: "chosen" })) };
  }
  draft.source = source;
  return render(
    <MemoryRouter initialEntries={["/plan/edit"]}>
      <Routes>
        <Route path="/plan/edit/*" element={<PlanEditPage />} />
      </Routes>
    </MemoryRouter>,
  );
};

describe("Edit plan's hub", () => {
  it("names each kind in a traveler's words, with what the count counts", () => {
    hub({ restaurants: 2, destinations: 1 });
    const food = screen.getByRole("link", { name: /Restaurants/ });
    expect(within(food).getByText("2 restaurants")).toBeTruthy();
    expect(within(screen.getByRole("link", { name: /Cities and towns/ })).getByText("1 place")).toBeTruthy();
    // The data model's names are gone.
    for (const old of ["Budget rows", "Retired facts", "Other names for things", "Notes for translation", "Photo permissions"]) expect(screen.queryByText(old), old).toBeNull();
  });

  it("a trip with nothing in its plan is told where to begin; one with something is not", () => {
    hub();
    expect(screen.getByRole("heading", { name: "Start with the places on your route" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add a city or town" }).getAttribute("href")).toBe("/plan/edit/destinations/new");
    expect(screen.getByRole("link", { name: /fill in the trip profile so Robotita can draft a first outline/ }).getAttribute("href")).toBe("/profile");
    cleanup();
    hub({ destinations: 1 });
    expect(screen.queryByRole("heading", { name: "Start with the places on your route" })).toBeNull();
  });

  // O.10g: a trip with its profile and no outline yet says it waits, and the way to start by hand stays.
  it("a new trip whose first outline is waiting says so, keeps the add button, and drops the profile link", () => {
    draft.kickoffWaiting = true;
    const { container } = hub();
    expect(container.querySelector("[data-kickoff-waiting]")?.textContent).toContain("Waiting for");
    expect(screen.getByRole("link", { name: "Add a city or town" }).getAttribute("href")).toBe("/plan/edit/destinations/new");
    expect(screen.queryByRole("link", { name: /fill in the trip profile/ })).toBeNull();
  });

  // Q.22: the sentence is Approvals' own; Edit plan has no proposal in view, so it said it above an empty plan and above a plan with nothing waiting.
  it("does not say what approving does: that sentence stays on Approvals", () => {
    for (const rows of [{}, { destinations: 1 }]) {
      const { container } = hub(rows);
      expect(container.textContent).not.toContain(t.collab.reachesPlan("Robotita"));
      cleanup();
    }
  });

  // Q.19: a trip that has never published is served the plan that came with the app, so its pages show a plan while its draft is empty.
  // The editor must not call that a new trip.
  it("a trip that has never published does not offer the empty-trip start, and says why its lists are empty", () => {
    hub({}, null);
    expect(screen.queryByRole("heading", { name: t.planEdit.firstStep.title })).toBeNull();
    expect(screen.getByRole("heading", { name: t.planEdit.notAdopted.title })).toBeTruthy();
    expect(screen.getByText(t.planEdit.notAdopted.body)).toBeTruthy();
    cleanup();
    // A trip created here publishes an empty first version, and is told where to begin.
    hub({}, 1);
    expect(screen.getByRole("heading", { name: t.planEdit.firstStep.title })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: t.planEdit.notAdopted.title })).toBeNull();
    cleanup();
    // Once something is in the draft there is nothing to explain.
    hub({ destinations: 1 }, null);
    expect(screen.queryByRole("heading", { name: t.planEdit.notAdopted.title })).toBeNull();
  });
});
