// @vitest-environment jsdom
/**
 * Roadmap D.13 (O-F39, T7): Look and Trip profile go from the page's h1 to h2 sections, never skipping a level, with the Look editor open
 * and on every part of the profile. The pages are drawn as they ship (their own frame and title), with the people and the API faked.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { GALLERY } from "@/shared/theme-presets";
import { emptyProfileFields } from "@/shared/trip-profile";
import { installFixtureSettings } from "@/test/trip-settings";

const host = vi.hoisted(() => ({ byHand: false }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => null,
  usePeople: () => ({ state: { triage: { enabled: false, running: false, by_hand: host.byHand } }, me: { name: "Alex", admin: true }, myId: "u1", online: true, readOnly: false, roster: [{ id: "u1", name: "Alex" }], personName: (_id: string, n?: string) => n ?? "Alex" } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/content", () => ({ useContent: () => ({ data: { changesets: [] }, status: "ready", reload: () => {} } satisfies ContentResult)} satisfies ContentMock));
vi.mock("@/lib/people-api", () => ({
  ApiError: class extends Error {},
  request: async () => ({}),
  api: async (_m: string, url: string) => {
    if (url === "/api/trip/theme") return { theme: GALLERY[0].theme, looks: GALLERY.map((g) => ({ id: g.id, name: g.name, theme: g.theme, builtIn: true })), canSave: true };
    if (url === "/api/trip/profile") return { profile: { ...emptyProfileFields(), sources: [{ url: "https://example.org/eat", label: "The city guide", kinds: ["food"] }], version: 1, updatedAt: "2026-11-24T00:00:00Z", updatedBy: "u1" }, canEdit: true, sources_looked_at: "2026-11-26T10:00:00.000Z" };
    if (url === "/api/trip/resources") return { resources: [] };
    return {};
  },
}));

import LookPage from "./LookPage";
import ProfilePage from "./ProfilePage";
import type { ContentMock, ContentResult, PeopleData, PeopleMock } from "@/test/typed-mocks";

afterEach(cleanup);
installFixtureSettings();

/** Each heading's level after the one before it: none may be more than one deeper, and the first is the page's h1. */
function skipped(): string[] {
  const levels = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].map((h) => ({ level: Number(h.tagName[1]), text: h.textContent?.trim() }));
  expect(levels[0]?.level, "the page starts at its h1").toBe(1);
  return levels.flatMap((h, i) => (i > 0 && h.level > levels[i - 1].level + 1 ? [`h${levels[i - 1].level} "${levels[i - 1].text}" to h${h.level} "${h.text}"`] : []));
}

const draw = async (page: React.ReactNode) => {
  await act(async () => {
    render(<MemoryRouter>{page}</MemoryRouter>);
  });
};

describe("heading order", () => {
  it("Look: the gallery, and the editor open", async () => {
    await draw(<LookPage />);
    await screen.findByText(t.look.start);
    expect(skipped()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: t.look.edit }));
    expect(screen.getByRole("heading", { name: t.look.colours, level: 2 })).toBeTruthy();
    expect(skipped()).toEqual([]);
  });

  it("Trip profile: every part", async () => {
    await draw(<ProfilePage />);
    const parts = await screen.findByRole("group", { name: t.profile.parts });
    const buttons = [...parts.querySelectorAll("button")];
    expect(buttons.length).toBe(7); // the four sections, dates and passports, sites to search, links and files
    for (const b of buttons) {
      await act(async () => {
        fireEvent.click(b);
      });
      expect(document.querySelectorAll("h2").length, b.textContent ?? "").toBeGreaterThan(0);
      expect(skipped(), b.textContent ?? "").toEqual([]);
    }
  });
});

describe("Trip profile where no assistant runs (roadmap G.9)", () => {
  afterEach(() => {
    host.byHand = false;
  });

  /** The page's text with each of its parts opened in turn. */
  const everyPart = async () => {
    await draw(<ProfilePage />);
    const parts = await screen.findByRole("group", { name: t.profile.parts });
    const texts = [document.body.textContent];
    for (const b of parts.querySelectorAll("button")) {
      await act(async () => {
        fireEvent.click(b);
      });
      texts.push(document.body.textContent);
    }
    return texts.join("\n");
  };

  it("no part promises planning help, a search of the sites, or a day they were last looked at", async () => {
    const promises = [t.profile.lede, t.profile.notesHelp, t.profile.sources.lede, t.profile.sources.title, t.profile.resources.panelLede];
    const withOne = await everyPart();
    for (const p of promises) expect(withOne).toContain(p);
    expect(withOne).toContain("Last looked: ");
    cleanup();
    host.byHand = true;
    const byHand = await everyPart();
    expect(byHand).toContain(t.byHand.profile.sourcesTitle);
    expect(byHand).not.toContain("Last looked");
    for (const p of promises) expect(byHand).not.toContain(p);
    for (const p of [t.byHand.profile.lede, t.byHand.profile.notesHelp, t.byHand.profile.sourcesLede, t.byHand.profile.resourcesPanelLede]) expect(byHand).toContain(p);
  });
});
