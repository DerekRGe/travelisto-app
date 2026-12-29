// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotifyState } from "@/shared/notify";

const m = vi.hoisted(() => ({
  state: null as NotifyState | null,
  support: "supported" as "supported" | "needs-install" | "unsupported",
  perm: "default" as NotificationPermission,
  subscribe: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
  /** Set to make GET /api/notify fail, or wait. */
  load: null as null | (() => Promise<NotifyState>),
}));
const viewer = vi.hoisted(() => ({ admin: false }));
vi.mock("@/lib/people", () => ({ usePeople: () => ({ viewer: { name: "Blair", email: "blair@example.com", role: "traveler", admin: viewer.admin || undefined } } satisfies PeopleData) } satisfies PeopleMock));
vi.mock("@/lib/notify", () => ({
  pushSupport: () => m.support,
  permission: () => m.perm,
  loadNotify: async () => (m.load ? m.load() : m.state),
  currentSubscription: async () => null,
  subscribeDevice: m.subscribe,
  unsubscribeDevice: vi.fn(async () => {}),
  saveNotifyPrefs: m.save,
  sendTestNotification: m.test,
}));

import { resetNotifyState } from "@/lib/notify-state";
import { NotificationSettings, useNotificationSummary } from "./NotificationSettings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const base = (over: Partial<NotifyState> = {}): NotifyState => ({
  configured: true,
  public_key: "BPUB",
  email_fallback: false,
  kinds: ["approval", "journal-post"],
  prefs: { enabled: false, kinds: {} },
  subscriptions: [],
  prompt_dismissals: 0,
  ...over,
});

beforeEach(() => {
  resetNotifyState();
  m.load = null;
  m.state = base();
  m.support = "supported";
  m.perm = "default";
  m.subscribe.mockReset();
  m.save.mockReset();
  m.test.mockReset();
});

describe("Settings → Notifications", () => {
  it("says it is loading, in the place the settings will be (roadmap D.16, F7)", async () => {
    let answer: (s: NotifyState) => void = () => {};
    m.load = () => new Promise((r) => (answer = r));
    render(<NotificationSettings />);
    expect(screen.getByRole("region", { name: "Notifications" })).toContainElement(screen.getByTestId("notify-loading"));
    expect(screen.getByRole("status")).toHaveTextContent("Loading your notification settings…");
    answer(base());
    expect(await screen.findByRole("switch", { name: /notify me/i })).toBeInTheDocument();
    expect(screen.queryByTestId("notify-loading")).toBeNull();
  });

  it("a failed load stays on the page with Try again, which loads them (roadmap D.16, F7)", async () => {
    m.load = () => Promise.reject(new Error("offline"));
    render(<NotificationSettings />);
    const failed = await screen.findByRole("alert");
    expect(failed).toHaveTextContent("Couldn't load your notification settings.");
    expect(screen.queryByRole("switch")).toBeNull();
    // Still failing: it is still said.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load");
    m.load = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("switch", { name: /notify me/i })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the Settings list's line follows the same settings: loading, failed, off, on, and how many kinds", async () => {
    const Line = () => <p data-testid="line">{useNotificationSummary()}</p>;
    const line = () => screen.getByTestId("line").textContent;
    m.load = () => Promise.reject(new Error("offline"));
    const first = render(<Line />);
    expect(line()).toBe("Loading…");
    await waitFor(() => expect(line()).toBe("Couldn't load"));
    first.unmount();
    resetNotifyState();
    m.load = null;
    // Beside the panel, as on a laptop: one copy, so a switch changes the line.
    m.save.mockResolvedValue({ enabled: true, kinds: { approval: { enabled: false, channel: "auto" } } });
    m.subscribe.mockResolvedValue("granted");
    render(
      <>
        <Line />
        <NotificationSettings />
      </>,
    );
    await waitFor(() => expect(line()).toBe("Off"));
    fireEvent.click(screen.getByRole("switch", { name: /notify me/i }));
    await waitFor(() => expect(line()).toBe("On · 1 of 2"));
  });

  it("without push on the server a traveler gets one plain line, with no setting's name and no command", async () => {
    m.state = base({ configured: false, public_key: null });
    const { container } = render(<NotificationSettings />);
    expect(await screen.findByTestId("notify-unavailable")).toHaveTextContent("Notifications are not available on this trip yet.");
    expect(container.textContent).not.toMatch(/VAPID|wrangler|secret/);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("Send a test sits with this device's delivery, only once notifications arrive here (roadmap D.16, F8)", async () => {
    m.state = base({ email_fallback: true, prefs: { enabled: true, kinds: {} } });
    m.support = "unsupported";
    m.test.mockResolvedValue({ sent: "email" });
    render(<NotificationSettings />);
    const device = await screen.findByRole("region", { name: "This device" });
    const test = screen.getByRole("button", { name: "Send a test" });
    expect(device).toContainElement(test);
    expect(screen.getByRole("region", { name: "Notifications" })).not.toContainElement(test);
    fireEvent.click(test);
    await waitFor(() => expect(m.test).toHaveBeenCalledTimes(1));
  });

  it("with notifications off and nothing in the way, there is no device panel and no test", async () => {
    render(<NotificationSettings />);
    await screen.findByRole("switch", { name: /notify me/i });
    expect(screen.queryByRole("region", { name: "This device" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send a test" })).toBeNull();
  });

  it("tells a trip owner in plain words when push isn't set up, with no setting's name and no command (roadmap D.14, O-F11)", async () => {
    viewer.admin = true;
    try {
      m.state = base({ configured: false, public_key: null });
      const { container } = render(<NotificationSettings />);
      expect(await screen.findByTestId("notify-unavailable")).toHaveTextContent("Notifications are not available on this trip yet.");
      expect(container.textContent).not.toMatch(/VAPID|wrangler|secret/);
    } finally {
      viewer.admin = false;
    }
  });

  it("shows a platform admin which setting is missing and the command the server sent", async () => {
    m.state = base({ configured: false, public_key: null, setup_problems: ["VAPID_PUBLIC_KEY:missing"], setup_command: "npx wrangler secret put NAME" });
    render(<NotificationSettings />);
    const box = await screen.findByTestId("notify-setup");
    expect(box).toHaveTextContent("VAPID_PUBLIC_KEY is missing or empty.");
    expect(screen.getByText(/Set each one again with: npx wrangler secret put NAME/)).toBeInTheDocument();
  });

  it("never asks for permission until the switch is turned on, then saves", async () => {
    m.subscribe.mockResolvedValue("granted");
    m.save.mockResolvedValue({ enabled: true, kinds: {} });
    render(<NotificationSettings />);
    const master = await screen.findByRole("switch", { name: /notify me/i });
    expect(m.subscribe).not.toHaveBeenCalled();
    expect(screen.queryByRole("switch", { name: /proposals/i })).toBeNull();
    fireEvent.click(master);
    await waitFor(() => expect(m.save).toHaveBeenCalledWith({ enabled: true }));
    expect(m.subscribe).toHaveBeenCalledWith("BPUB");
    // Turning it on doesn't unfold the list: one row says everything is on, and opens it.
    expect(screen.queryByRole("switch", { name: /proposals to approve/i })).toBeNull();
    const row = await screen.findByRole("button", { name: /choose what you get/i });
    expect(row).toHaveTextContent(/all on/i);
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(await screen.findByRole("switch", { name: /proposals to approve/i })).toBeChecked();
    expect(screen.getByText(/quiet from 22:00/i)).toBeInTheDocument();
  });

  it("says how many kinds are on without opening the list, and saves a kind turned off", async () => {
    m.state = base({ prefs: { enabled: true, kinds: { approval: { enabled: false, channel: "auto" } } } });
    m.save.mockResolvedValue({ enabled: true, kinds: { approval: { enabled: false, channel: "auto" }, "journal-post": { enabled: false, channel: "auto" } } });
    render(<NotificationSettings />);
    const row = await screen.findByRole("button", { name: /choose what you get/i });
    expect(row).toHaveTextContent("1 of 2 on");
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("switch", { name: /new journal posts/i }));
    await waitFor(() => expect(m.save).toHaveBeenCalledWith({ kinds: { "journal-post": { enabled: false, channel: "auto" } } }));
    await waitFor(() => expect(row).toHaveTextContent("0 of 2 on"));
  });

  it("stays off when the person says no to the browser", async () => {
    m.subscribe.mockResolvedValue("denied");
    render(<NotificationSettings />);
    fireEvent.click(await screen.findByRole("switch", { name: /notify me/i }));
    await waitFor(() => expect(m.subscribe).toHaveBeenCalled());
    expect(m.save).not.toHaveBeenCalled();
    expect(await screen.findByText(/blocked for this app/i)).toBeInTheDocument();
  });

  it("explains Add to Home Screen on an iPhone browser tab, and can't be turned on there without email", async () => {
    m.support = "needs-install";
    render(<NotificationSettings />);
    expect(await screen.findByText(/add the app to your home screen/i)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /notify me/i })).toBeDisabled();
  });

  it("shows a family member (journal posts only) just the one switch", async () => {
    m.state = base({ kinds: ["journal-post"], prefs: { enabled: true, kinds: {} } });
    render(<NotificationSettings />);
    // One kind needs no list: the main switch is that kind.
    expect(await screen.findByRole("switch", { name: /notify me/i })).toBeChecked();
    expect(screen.queryByRole("button", { name: /choose what you get/i })).toBeNull();
    expect(screen.queryByRole("switch", { name: /proposals|journal/i })).toBeNull();
    expect(screen.getByText(/quiet from 22:00/i)).toBeInTheDocument();
  });
});
