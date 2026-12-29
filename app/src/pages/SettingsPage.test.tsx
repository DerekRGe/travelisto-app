// @vitest-environment jsdom
/**
 * The Settings page (roadmap U.4, D.16): a short list of four places, each with the choice in force, and each place at its own
 * address. "This trip" is the travelers', each row only to whom it was open before it moved here (Look and the trip's languages
 * to owners, the group rules read-only to other travelers); never a follower's. On a laptop the list stays beside the open place.
 * Back between them is app/nav.test.ts; the page in a browser is e2e/view-as-family.spec.ts.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LANGS, nativeName } from "@/shared/languages";
import { RELEASE_VERSION } from "@/shared/release";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

type Who = { role: "owner" | "traveler" | "follower"; connection?: "online" | "loading"; signedIn?: boolean; archived?: boolean };
let who: Who = { role: "owner" };
const saveLang = vi.fn(async (_l: string) => {});
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => fake(),
  useOptionalPeople: () => fake(),
} satisfies PeopleMock));
function fake() {
  const family = who.role === "follower";
  const viewer = who.signedIn === false ? null : { name: "Sam", email: "sam@example.com", role: family ? ("family" as const) : ("traveler" as const), travelers: [], admin: who.role === "owner" || undefined, archived: who.archived, portal_url: "https://portal.example.test/" };
  return { isFamily: family, isTraveler: !family && !!viewer, viewer, me: family ? null : viewer, connection: who.connection ?? "online", online: true, readOnly: false, state: null, saveLang, signOut: async () => {} } satisfies PeopleData;
}
vi.mock("@/lib/theme", async (orig) => ({ ...(await orig<typeof import("@/lib/theme")>()), useTheme: () => ({ mode: "dark", setMode: () => {}, cycle: () => {} }) }));
// The notifications panel has its own data and tests: here only where it sits, and its line in the list.
vi.mock("@/components/NotificationSettings", async (orig) => ({
  hasNotificationSettings: (await orig<typeof import("@/components/NotificationSettings")>()).hasNotificationSettings,
  NotificationSettings: () => <section aria-label="Notifications panel" />,
  useNotificationSummary: () => "On · 5 of 8",
}));
// The trip-settings write of the unavailable-hours switch: recorded, answered with the settings as the Worker would.
const sent = vi.fn();
vi.mock("@/lib/people-api", async (orig) => {
  const real = await orig<typeof import("@/lib/people-api")>();
  return {
    ...real,
    api: async (method: string, path: string, body?: unknown, ...rest: unknown[]) => {
      if (path !== "/api/trip/settings") return (real.api as (...a: unknown[]) => unknown)(method, path, body, ...rest);
      sent(method, path, body);
      const { tripSettings: now } = await import("@/shared/trip-settings");
      const { unavailableHours: _off, ...rest2 } = now();
      return (body as { unavailableHours: boolean }).unavailableHours ? { ...rest2, unavailableHours: true } : rest2;
    },
  };
});
const preview = vi.fn();
vi.mock("@/lib/view-as", () => ({ viewingAsFamily: () => false, setViewingAsFamily: (on: boolean) => preview(on) }));

const { default: SettingsPage } = await import("./SettingsPage");
const { CurrencyProvider } = await import("@/lib/currency");
const { FeedbackProvider } = await import("@/components/FeedbackHost");
const { LangProvider } = await import("@/i18n");
const { SETTINGS_SECTIONS } = await import("@/app/nav");
const { installTripSettings, tripSettings } = await import("@/shared/trip-settings");

/** A laptop's width, or a phone's (jsdom has no matchMedia of its own). */
function width(wide: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: wide && q.includes("min-width: 64rem"), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
}

function show(role: Who["role"], at = "/settings", more: Partial<Who> = {}) {
  who = { role, ...more };
  const page = (
    <LangProvider>
      <CurrencyProvider>
        <FeedbackProvider>
          <SettingsPage />
        </FeedbackProvider>
      </CurrencyProvider>
    </LangProvider>
  );
  // The same routes as the app's table (app/router.tsx), with a marker for every other page.
  const router = createMemoryRouter([{ path: "/settings", element: page }, ...SETTINGS_SECTIONS.map((s) => ({ path: s.to, element: page })), { path: "*", element: <p>another page</p> }], { initialEntries: [at] });
  return { router, ...render(<RouterProvider router={router} />) };
}
const rows = () => within(screen.getByRole("region", { name: "Settings" })).getAllByRole("link");

beforeEach(() => {
  width(false);
  saveLang.mockReset().mockResolvedValue(undefined);
  preview.mockReset();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  who = { role: "owner" };
});

describe("the Settings list", () => {
  it("is who is signed in and four places, and none of the controls behind them (roadmap D.16, F1)", () => {
    show("owner");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(rows().map((a) => a.getAttribute("href"))).toEqual(["/settings/display", "/settings/notifications", "/settings/trip", "/settings/account"]);
    expect(screen.getAllByRole("link")).toHaveLength(4);
    for (const role of ["switch", "radio", "checkbox", "button", "combobox"]) expect(screen.queryAllByRole(role), role).toEqual([]);
    expect(screen.queryAllByRole("heading", { level: 2 })).toEqual([]);
  });

  it("each place says the choice in force, in one line (F2)", () => {
    show("owner");
    const line = (id: string) => screen.getByTestId(`settings-summary-${id}`).textContent;
    const multi = tripSettings().languages.length > 1;
    // No exchange rates have loaded here, so prices show in the trip's own currency.
    expect(line("display")).toBe([multi ? "English" : null, "Dark", tripSettings().money.localCurrency].filter(Boolean).join(" · "));
    expect(line("notifications")).toBe("On · 5 of 8");
    expect(line("trip")).toBe("People, trip look, rules");
    expect(line("account")).toBe("Help, feedback, sign out");
    cleanup();
    show("traveler");
    expect(line("trip")).toBe("People, trip profile, rules");
  });

  it("shows the person's own role under their name: Owner for an owner (as People does), Traveler for a traveler", () => {
    const { unmount } = show("owner");
    expect(screen.getByText("Sam").nextElementSibling?.textContent).toBe("Owner");
    unmount();
    show("traveler");
    expect(screen.getByText("Sam").nextElementSibling?.textContent).toBe("Traveler");
  });

  it("a follower has no This trip, and a price is no part of their display line", () => {
    show("follower");
    expect(rows().map((a) => a.getAttribute("href"))).toEqual(["/settings/display", "/settings/notifications", "/settings/account"]);
    expect(screen.getByTestId("settings-summary-display").textContent).not.toContain(tripSettings().money.localCurrency);
  });

  it("someone signed out, or on an archived trip, has no Notifications: nothing there could be changed", () => {
    show("traveler", "/settings", { archived: true });
    expect(rows().map((a) => a.getAttribute("href"))).toEqual(["/settings/display", "/settings/trip", "/settings/account"]);
    cleanup();
    show("traveler", "/settings", { signedIn: false });
    expect(rows().map((a) => a.getAttribute("href"))).toEqual(["/settings/display", "/settings/account"]);
  });

  it("a row opens its place, and back on the list that row is where focus is sent (the shell reads data-route-focus)", async () => {
    const { router } = show("owner");
    fireEvent.click(screen.getByRole("link", { name: /This trip/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "This trip" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/trip");
    await router.navigate(-1);
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(document.querySelectorAll("[data-route-focus]")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /This trip/ })).toHaveAttribute("data-route-focus");
  });
});

describe("a place of Settings, opened at its own address", () => {
  it("Display & language: the language under Your account, appearance, prices and the Add button under This device (F3)", () => {
    show("traveler", "/settings/display");
    expect(screen.getByRole("heading", { level: 1, name: "Display & language" })).toBeInTheDocument();
    const device = screen.getByRole("region", { name: "This device" });
    expect(within(device).getByRole("radiogroup", { name: "Appearance" })).toBeInTheDocument();
    expect(within(device).getByRole("switch", { name: /Show the Add button/ })).toBeInTheDocument();
    expect(within(device).getByText("Show prices in")).toBeInTheDocument();
    expect(device.parentElement).toHaveTextContent("Saved on this device only.");
    // The trip's currency list is everyone's: adding to it is not here.
    expect(screen.queryByRole("button", { name: /Add a currency/ })).toBeNull();
    // The hint names where the button is now: the phone's header (decided 2026-12-06), not above the tab bar (F4).
    expect(within(device).getByText(/at the top of the screen on a phone/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/tab bar/);
    // The language picker, under "Your account", is there only when the trip offers more than one language.
    const picks = tripSettings().languages.length > 1;
    expect(screen.queryAllByRole("radiogroup", { name: "Language" })).toHaveLength(picks ? 1 : 0);
    expect(screen.queryAllByRole("region", { name: "Your account" })).toHaveLength(picks ? 1 : 0);
    expect(document.body.textContent?.includes("Follows you to every device you sign in on.")).toBe(picks);
  });

  it("a follower's display is the language and the appearance: no prices, no Add button", () => {
    show("follower", "/settings/display");
    const device = screen.getByRole("region", { name: "This device" });
    expect(within(device).getByRole("radiogroup", { name: "Appearance" })).toBeInTheDocument();
    expect(within(device).queryByRole("switch")).toBeNull();
    expect(within(device).queryByText("Show prices in")).toBeNull();
  });

  it("Notifications holds the notifications panel", () => {
    show("follower", "/settings/notifications");
    expect(screen.getByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Notifications panel" })).toBeInTheDocument();
  });

  it("This trip, for an owner: each of the trip's pages, the rules to change, the trip's languages and currencies, and the family preview", () => {
    show("owner", "/settings/trip");
    expect(screen.getByText("Shared by everyone on this trip.")).toBeInTheDocument();
    const pages = screen.getByRole("region", { name: "This trip" });
    expect(within(pages).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/people", "/look", "/profile", "/history"]);
    expect(within(pages).getByRole("link", { name: /^Trip look/ })).toHaveTextContent("Colours, fonts and backdrop");
    const rules = screen.getByRole("region", { name: "Group rules" });
    expect(within(rules).getAllByRole("button").length).toBe(3); // each rule opens to be changed
    // The trip's languages are rows like every other setting (issue 65): a switch each, the last one on kept on, and the save only once something changed.
    const langs = screen.getByRole("region", { name: "Languages for this trip" });
    const offered = tripSettings().languages;
    expect(within(langs).getAllByRole("switch").map((s) => (s as HTMLInputElement).checked)).toEqual(LANGS.map((l) => offered.includes(l)));
    expect(within(langs).queryByRole("button", { name: "Save languages" })).toBeNull();
    const disabled = within(langs).getAllByRole("switch").filter((sw) => (sw as HTMLInputElement).disabled);
    expect(disabled.map((sw) => sw.getAttribute("aria-label") ?? sw.textContent)).toHaveLength(offered.length === 1 ? 1 : 0);
    const other = LANGS.find((l) => !offered.includes(l)) ?? LANGS.find((l) => l !== offered[0])!;
    fireEvent.click(within(langs).getByRole("switch", { name: nativeName(other) }));
    expect(within(langs).getByRole("button", { name: "Save languages" })).toBeEnabled();
    fireEvent.click(within(langs).getByRole("button", { name: "Cancel" }));
    expect(within(langs).queryByRole("button", { name: "Save languages" })).toBeNull();
    // Adding a currency changes the trip's list for everyone, so it is here (F11).
    const currencies = screen.getByRole("region", { name: "Currencies" });
    expect(within(currencies).getByTestId("trip-currencies")).toHaveTextContent(tripSettings().money.localCurrency);
    expect(within(currencies).getByRole("button", { name: /Add a currency/ })).toBeInTheDocument();
  });

  it("This trip, for an owner: a switch for unavailable hours, saved through the trip's settings (decided 2026-12-09)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      show("owner", "/settings/trip");
      const group = screen.getByRole("region", { name: "Unavailable hours" });
      const sw = within(group).getByRole("switch", { name: "Travelers mark hours they can't join" }) as HTMLInputElement;
      // The sample trip has them on.
      expect(sw.checked).toBe(true);
      expect(group).toHaveTextContent(/already marked are kept/);
      fireEvent.click(sw);
      await vi.waitFor(() => expect(sent).toHaveBeenCalledWith("PATCH", "/api/trip/settings", { unavailableHours: false }));
      await vi.waitFor(() => expect(tripSettings().unavailableHours).toBeUndefined());
      expect(sw.checked).toBe(false);
      // Not a traveler's switch.
      cleanup();
      show("traveler", "/settings/trip");
      expect(screen.queryByRole("region", { name: "Unavailable hours" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("This trip, for a traveler who is not an owner: what they could open before (People, the profile, History), the rules read-only, and adding a currency", () => {
    show("traveler", "/settings/trip");
    const pages = screen.getByRole("region", { name: "This trip" });
    expect(within(pages).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/people", "/profile", "/history"]);
    // Owner-only: the look (the Worker refuses anyone else its data) and the trip's languages.
    expect(screen.queryByRole("region", { name: "Languages for this trip" })).toBeNull();
    const rules = screen.getByRole("region", { name: "Group rules" });
    expect(within(rules).queryAllByRole("button")).toEqual([]);
    expect(within(rules).getByText("Proposals pass")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Add a currency/ })).toBeInTheDocument();
  });

  it("the family preview is a thing to open, for an owner and for any other traveler, and says the role stays (F5)", () => {
    for (const role of ["owner", "traveler"] as const) {
      show(role, "/settings/trip");
      expect(screen.queryByRole("switch", { name: /family/i })).toBeNull();
      expect(screen.getByText("See what family followers see, on this device. Your role stays the same.")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Preview family view" }));
      expect(preview).toHaveBeenLastCalledWith(true);
      cleanup();
    }
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it("Help & account: help, feedback, every trip, and Sign out last, for an owner, a traveler and a follower (roadmap D.14, O-F12)", () => {
    for (const role of ["owner", "traveler", "follower"] as const) {
      const view = show(role, "/settings/account");
      expect(screen.getByRole("link", { name: "All trips" })).toHaveAttribute("href", "https://portal.example.test/");
      expect(screen.getByRole("link", { name: "Help" })).toHaveAttribute("href", "https://portal.example.test/help"); // the one help page, on the portal's address (roadmap U.6)
      expect(screen.getByRole("button", { name: /Send feedback/ })).toBeInTheDocument(); // one entry for the whole app (roadmap U.7)
      const controls = [...view.container.querySelectorAll("a, button, input, select")];
      expect(controls.at(-1)).toHaveAccessibleName("Sign out");
      const version = screen.getByTestId("app-version");
      expect(version).toHaveTextContent(`Version ${RELEASE_VERSION}`); // the release this app is (roadmap O.13)
      // The version line is text, not a control, so it sits after Sign out in the document without being the last control.
      expect(controls.at(-1)!.compareDocumentPosition(version) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      view.unmount();
    }
  });

  it("lists the feedback shortcut only where there is a keyboard, hidden on a touch screen (roadmap D.14, O-F27)", () => {
    show("owner", "/settings/account");
    // Tailwind's pointer-fine variant is `@media (pointer: fine)`: hidden by default, shown with a mouse or trackpad.
    expect(screen.getByTestId("feedback-shortcut")).toHaveClass("hidden", "pointer-fine:inline");
  });

  it("a follower who opens This trip's address gets the list instead: it is not theirs", async () => {
    const { router } = show("follower", "/settings/trip");
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings");
    expect(screen.queryByRole("region", { name: "Group rules" })).toBeNull();
    expect(screen.queryByRole("link", { name: /People/ })).toBeNull();
  });

  it("while it is not yet known who is signed in, This trip's address waits rather than turning a traveler away", () => {
    const { router } = show("traveler", "/settings/trip", { signedIn: false, connection: "loading" });
    expect(router.state.location.pathname).toBe("/settings/trip");
  });
});

describe("the language, saved to the account (roadmap D.16, F9)", () => {
  // A trip offered in two languages (the sample trip has one).
  beforeEach(() => installTripSettings({ ...tripSettings(), languages: ["en", "es-MX"] }));
  afterEach(() => installTripSettings(null));
  const language = () => screen.getByRole("radiogroup", { name: /^(Language|Idioma)$/ });
  const pick = (name: string) => fireEvent.click(within(language()).getByRole("radio", { name }));
  /** Leave the app in English, with that save answered, for the tests after. */
  const backToEnglish = async () => {
    const before = saveLang.mock.calls.length;
    pick("English");
    await vi.waitFor(() => expect(saveLang.mock.calls.length).toBe(before + 1));
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  };

  it("the language is the account's and the rest this device's, each said once", () => {
    show("follower", "/settings/display");
    const account = screen.getByRole("region", { name: "Your account" });
    expect(within(account).getByRole("radiogroup", { name: "Language" })).toBeInTheDocument();
    expect(account).toHaveTextContent("Follows you to every device you sign in on.");
    expect(screen.getByRole("region", { name: "This device" })).toHaveTextContent("Saved on this device only.");
    expect(screen.queryByTestId("language-unsaved")).toBeNull();
  });

  it("a save that fails stays said, with Try again, which saves the language now in use", async () => {
    saveLang.mockRejectedValueOnce(new Error("offline"));
    show("traveler", "/settings/display");
    pick("Español (México)");
    const said = await screen.findByTestId("language-unsaved");
    expect(said).toHaveAttribute("role", "alert");
    expect(saveLang.mock.calls).toEqual([["es-MX"]]);
    // The app is in the picked language already: only the account is behind.
    expect(within(language()).getByRole("radio", { name: "Español (México)" })).toBeChecked();
    fireEvent.click(within(said).getByRole("button"));
    await vi.waitFor(() => expect(screen.queryByTestId("language-unsaved")).toBeNull());
    expect(saveLang.mock.calls).toEqual([["es-MX"], ["es-MX"]]);
    await backToEnglish();
  });

  it("a save that goes through says nothing", async () => {
    show("traveler", "/settings/display");
    pick("Español (México)");
    await vi.waitFor(() => expect(saveLang.mock.calls).toEqual([["es-MX"]]));
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.queryByTestId("language-unsaved")).toBeNull();
    await backToEnglish();
  });
});

describe("on a laptop", () => {
  beforeEach(() => width(true));

  it("the list stays beside the open place: Settings opens the first, and the open one is marked", () => {
    show("owner");
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
    const list = screen.getByRole("navigation", { name: "Settings" });
    expect(within(list).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/settings/display", "/settings/notifications", "/settings/trip", "/settings/account"]);
    expect(within(list).getByRole("link", { current: "page" })).toHaveAttribute("href", "/settings/display");
    expect(screen.getByRole("heading", { level: 2, name: "Display & language" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Appearance" })).toBeInTheDocument();
    // Arriving at Settings, focus goes to the page's own heading.
    expect(document.querySelector("[data-route-focus]")).toBeNull();
  });

  it("a row changes the place beside the list, at its address, and focus is sent to the place's name", async () => {
    const { router } = show("owner");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("link", { name: /This trip/ }));
    const title = await screen.findByRole("heading", { level: 2, name: "This trip" });
    expect(router.state.location.pathname).toBe("/settings/trip");
    expect(title).toHaveAttribute("data-route-focus");
    expect(screen.getByRole("link", { current: "page" })).toHaveAttribute("href", "/settings/trip");
    expect(screen.getByRole("region", { name: "Group rules" })).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Appearance" })).toBeNull();
  });
});
