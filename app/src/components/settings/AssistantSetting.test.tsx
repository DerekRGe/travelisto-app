// @vitest-environment jsdom
/**
 * Roadmap G.11: a trip owner's switch for the assistant in Settings, This trip. Only an owner, only where the host has one, only with
 * the feature switch on; what it sends is `assistantOff`, and a save that fails is put back and said.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Lang, useLang } from "@/i18n";
import type { TriageStatus } from "@/shared/api";
import { installTripSettings, tripSettings } from "@/shared/trip-settings";
import { installFixtureSettings } from "@/test/trip-settings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const state = vi.hoisted(() => ({ people: {} as PeopleData }));
vi.mock("@/lib/people", () => ({ useOptionalPeople: () => state.people, usePeople: () => state.people } satisfies PeopleMock));
vi.mock("@/components/GroupRulesSettings", () => ({ GroupRulesSettings: () => null }));
vi.mock("@/lib/currency", () => ({ AddCurrency: () => null, canAddCurrency: () => false, useDisplayCurrency: () => ({ currencies: [] }) }));
const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/people-api", () => ({ api }));
const toasted = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toasted }));

import { TripSettings } from "./TripSettings";

interface Who {
  admin?: boolean;
  offered?: boolean;
  on?: boolean;
}
const as = ({ admin = true, offered = true, on = true }: Who = {}) => {
  const me = { id: "u-1", name: "Alex", role: "traveler", admin, switches: { "trip-assistant-choice": on } };
  state.people = { me, viewer: me, online: true, readOnly: false, state: { triage: { assistant_offered: offered } as TriageStatus } } as unknown as PeopleData;
};
const show = () =>
  render(
    <MemoryRouter>
      <TripSettings />
    </MemoryRouter>,
  );
const LABEL = { en: "Robotita helps with this trip", "es-MX": "Robotita ayuda con este viaje" } as const;
const row = (lang: Lang = "en") => screen.queryByRole("switch", { name: new RegExp(`^${LABEL[lang]}`) }) as HTMLInputElement | null;
const inLanguage = (lang: Lang) => {
  function Set() {
    useLang().setLang(lang);
    return null;
  }
  render(<Set />);
  cleanup();
};

beforeEach(() => {
  installFixtureSettings();
  api.mockReset();
  api.mockImplementation(async (_m: string, _p: string, body: { assistantOff: boolean }) => {
    const { assistantOff: _was, ...rest } = tripSettings();
    return body.assistantOff ? { ...rest, assistantOff: true } : rest;
  });
  toasted.success.mockClear();
  toasted.error.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  inLanguage("en");
});

describe("the assistant's switch in Settings", () => {
  it.each<[string, Who]>([
    ["a traveler", { admin: false }],
    ["a host with no assistant", { offered: false }],
    ["a trip the feature is not out for", { on: false }],
  ])("is not shown to %s", (_who, who) => {
    as(who);
    show();
    expect(row()).toBeNull();
  });

  it.each<[Lang, string]>([
    ["en", "Turned off, a trip owner finishes ideas, forwarded emails and bookings by hand. Nothing already done is lost."],
    ["es-MX", "Si está apagado, un organizador del viaje termina a mano las ideas, los correos reenviados y las reservaciones. No se pierde nada de lo ya hecho."],
  ])("is on until turned off, and says what off means (%s)", (lang, footer) => {
    inLanguage(lang);
    as();
    show();
    expect(row(lang)?.checked).toBe(true);
    expect(screen.getByText(footer)).not.toBeNull();
  });

  it("shows a trip that turned it off as off, and turns it back on", async () => {
    installTripSettings({ ...tripSettings(), assistantOff: true });
    as();
    vi.useFakeTimers();
    show();
    expect(row()?.checked).toBe(false);
    await act(async () => void fireEvent.click(row()!));
    expect(api).toHaveBeenCalledWith("PATCH", "/api/trip/settings", { assistantOff: false });
    expect(tripSettings().assistantOff).toBeUndefined();
  });

  it("saves off", async () => {
    as();
    vi.useFakeTimers();
    show();
    await act(async () => void fireEvent.click(row()!));
    expect(api).toHaveBeenCalledWith("PATCH", "/api/trip/settings", { assistantOff: true });
    expect(toasted.success).toHaveBeenCalledWith("Saved. The app is reloading.");
    expect(row()?.checked).toBe(false);
  });

  it("puts the switch back and says so when the save fails", async () => {
    as();
    api.mockRejectedValue(new Error("offline"));
    show();
    await act(async () => void fireEvent.click(row()!));
    expect(row()?.checked).toBe(true);
    expect(row()?.disabled).toBe(false);
    expect(toasted.error).toHaveBeenCalledWith("That could not be saved. Try again when you are online.");
  });
});
