// @vitest-environment jsdom
/**
 * The portal's screens (src/portal/): My trips and Following (one at a time, behind a switch), the empty state, invitations, the New trip button by grant,
 * the account menu, and the admin page (grant, revoke with confirmation, the last-admin refusal). The Worker is a stand-in
 * `fetch`: what it enforces is proved in worker/portal.test.ts.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { AdminAccount, AdminTrip, AdminTripDetail, PortalGrant, PortalInvitation, PortalLook, PortalTripCard, PortalTrips } from "@/shared/portal";
import { PortalData, portalRoutes } from "./PortalApp";
import { formatDateRange } from "./text";
import { NEUTRAL_THEME } from "@/shared/theme-presets";

const look = (tile: string, seal?: string): PortalLook => ({
  ...(seal ? { seal } : {}),
  hero: "ridge",
  light: { tile, glyph: "#ffffff", paper: "#f8f5ee", ink: "#1b1b1b", accent: tile },
  dark: { tile: "#88c0d0", glyph: "#101820", paper: "#10161c", ink: "#eef2f4", accent: "#88c0d0" },
});
const trip = (over: Partial<PortalTripCard>): PortalTripCard => ({
  id: "t1",
  hostname: "one.test",
  name: "Alpine Loop",
  shortName: "Alpine",
  role: "owner",
  status: "live",
  url: "https://one.test/",
  dates: { start: "2026-02-15", end: "2026-02-21" }, // over by the page's today (below), so it is listed, not the next trip
  look: look("#2a5db0", "AL"),
  ...over,
});
const data = (trips: PortalTripCard[], grants: PortalGrant[] = [], email = "me@example.com"): PortalTrips => ({ email, trips, grants });

/** A stand-in Worker for the calls the screens make. */
function fakeServer(
  opts: { invitations?: PortalInvitation[]; accounts?: AdminAccount[]; trips?: AdminTrip[]; detail?: AdminTripDetail; off?: () => { status: number; body: unknown }; settings?: (body: Record<string, unknown>) => { status: number; body: unknown }; revoke?: (user: string, grant: string) => { status: number; body: unknown }; remove?: { status: number; body: unknown }; byHand?: boolean } = {},
) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url === "/api/portal/invitations" && method === "GET") return json({ invitations: opts.invitations ?? [] });
    if (/^\/api\/portal\/invitations\/[^/]+\/accept$/.test(url)) return json({ ok: true, role: "traveler", url: "https://one.test/" });
    if (url === "/api/auth/sign-out") return json({ success: true });
    if (url === "/api/portal/new-trip") return json({ parent: "example.test", looks: [{ id: "teal", name: "Teal and lines", look: look("#0b6a78", "TL"), theme: NEUTRAL_THEME, builtIn: true, mine: false }], by_hand: opts.byHand });
    if (/^\/api\/portal\/trips\/address\//.test(url)) return json({ status: "free", hostname: "x.example.test" });
    if (/^\/api\/portal\/trips\/[^/]+\/address$/.test(url) && method === "POST") return json({ id: "t9", name: "Soon", hostname: "soon.example.test", url: "http://soon.example.test/", status: "live", invited: [], notInvited: [], existing: true });
    if (/^\/api\/admin\/trips\/[^/]+\/address\/check$/.test(url) && method === "POST") return json({ id: "t3", name: "Soon", hostname: "soon.test", url: "http://soon.test/", status: "pending_address", invited: [], notInvited: [], existing: true });
    if (/^\/api\/admin\/trips\/[^/]+\/address\/attached$/.test(url) && method === "POST") return json({ id: "t3", name: "Soon", hostname: "soon.test", url: "http://soon.test/", status: "live", invited: [], notInvited: [], existing: true });
    if (url === "/api/admin/accounts") return json({ accounts: opts.accounts ?? [] });
    if (url === "/api/admin/people") return json({ accounts: (opts.accounts ?? []).map((a) => ({ ...a, off: false, trips: a.id === "u-b" ? [{ trip_id: "t1", trip_name: "Alpine Loop", role: "traveler" }] : [] })), trips: (opts.trips ?? []).map((t) => ({ id: t.id, name: t.name })) });
    if (/^\/api\/admin\/trips\/[^/]+\/members\/[^/]+$/.test(url)) return json({ ok: true });
    if (/^\/api\/admin\/accounts\/[^/]+\/(off|on)$/.test(url)) return opts.off ? json(opts.off().body, opts.off().status) : json({ ok: true });
    if (url === "/api/admin/usage")
      return json({
        days: Array.from({ length: 30 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`),
        limits: { requests_per_day: 100_000, database_bytes_total: 5_000_000_000, database_bytes_each: 1_000_000_000, file_bytes: 10_000_000_000 },
        trips: [{ id: "t1", name: "Alpine Loop", life: "active", storage: { db_bytes: 2_500_000, file_bytes: 1_234_000, file_count: 12, partial: false, counted_on: "2027-01-23" }, requests: [...Array(29).fill(0), 321], runs: { count: 3, minutes: 42, by_day: [...Array(29).fill(0), 42] } }],
        total: { db_bytes: 2_500_000, file_bytes: 1_234_000, requests: [...Array(29).fill(0), 321], runs: { count: 3, minutes: 42, by_day: [...Array(29).fill(0), 42] } },
      });
    if (url === "/api/admin/themes") return json({ looks: [{ id: "teal", name: "Teal and lines", builtIn: true, saved_by: null }] });
    if (opts.detail && url === `/api/admin/trips/${opts.detail.id}` && method === "GET") return json(opts.detail);
    if (opts.detail && url === `/api/admin/trips/${opts.detail.id}/settings` && method === "PATCH") return opts.settings ? json(opts.settings(body).body, opts.settings(body).status) : json({ ...opts.detail, settings: { ...opts.detail.settings, ...body } });
    if (url === "/api/admin/trips") return json({ trips: opts.trips ?? [] });
    if (opts.detail && opts.remove && url === `/api/admin/trips/${opts.detail.id}/delete` && method === "POST") return json(opts.remove.body, opts.remove.status);
    const g =/^\/api\/admin\/accounts\/([^/]+)\/grants(?:\?grant=(.+))?$/.exec(url);
    if (g && method === "PUT") return json({ grants: [{ grant: body.grant, max_trips: body.max_trips ?? null, granted_by: null, created_at: "t" }] });
    if (g && method === "DELETE") {
      const r = opts.revoke?.(g[1], decodeURIComponent(g[2])) ?? { status: 200, body: { grants: [] } };
      return json(r.body, r.status);
    }
    return json({ error: "not stubbed" }, 404);
  });
  return calls;
}

function show(d: PortalTrips, path = "/") {
  const router = createMemoryRouter(portalRoutes, { initialEntries: [path] });
  return render(
    <PortalData load={async () => d}>
      <RouterProvider router={router} />
    </PortalData>,
  );
}

/** A person at the page (the project has no user-event package): the few gestures these screens use, through testing-library's own events. */
const userEvent = {
  setup: () => ({
    click: async (el: Element) => void fireEvent.click(el),
    type: async (el: Element, value: string) => void fireEvent.change(el, { target: { value: (el as HTMLInputElement).value + value } }),
    keyboard: async (_keys: string) => void fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }),
  }),
};

beforeEach(() => {
  sessionStorage.clear(); // the new-trip form keeps its answers for the tab (form-draft.ts)
  document.documentElement.lang = "en";
  // The page's today, for the next trip and the days to go. Only the date is fixed: timers run, so findBy* still waits.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 27, 12) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the portal's trips", () => {
  it("tells a person who only follows trips so: a heading over the list, and a line on the next trip where an owner reads 'You own this trip' (P-F9)", async () => {
    fakeServer();
    show(data([trip({ id: "t3", name: "Gran Reunion", url: "https://three.test/", role: "follower", dates: { start: "2027-02-09", end: "2027-02-14" } })]));
    expect(await screen.findByRole("heading", { level: 2, name: "Trips you follow" })).toBeInTheDocument();
    const card = screen.getByRole("link", { name: "Open Gran Reunion" });
    expect(within(card).getByText(/You follow this trip/)).toBeInTheDocument();
    // The way in is on the card at every width (it was hidden on a phone): the Open row is in the markup, and CSS no longer hides it.
    expect(within(card).getByText("Open")).toBeInTheDocument();
  });

  it("shows the trips the person goes on and the ones they follow one at a time, each with its next trip first", async () => {
    fakeServer();
    show(
      data([
        trip({}),
        trip({ id: "t2", name: "Coast Weekend", url: "https://two.test/", role: "traveler", dates: { start: "2027-06-04", end: "2027-06-06" }, look: look("#9c3d2e", "CW") }),
        trip({ id: "t3", name: "Gran Reunion", url: "https://three.test/", role: "follower", dates: null }),
        trip({ id: "t4", name: "Ridge Walk", url: "https://four.test/", dates: { start: "2027-02-09", end: "2027-02-14" }, look: look("#0b6a78", "RW") }),
      ]),
    );
    const tabs = await screen.findByRole("tablist", { name: "Which trips" });
    const going = within(tabs).getByRole("tab", { name: "My trips" });
    const following = within(tabs).getByRole("tab", { name: "Following" });
    expect(going).toHaveAttribute("aria-selected", "true");
    expect(going).toHaveTextContent("3"); // owned and travelled on
    expect(following).toHaveTextContent("1");

    // My trips: Ridge Walk starts soonest, so it leads in its own colours, and shows nowhere else.
    const panel = screen.getByRole("tabpanel", { name: "My trips" });
    const next = within(panel).getByRole("region", { name: "Next up" });
    const nextLink = within(next).getByRole("link", { name: "Open Ridge Walk" });
    expect(nextLink).toHaveAttribute("href", "https://four.test/");
    expect(nextLink).toHaveTextContent(formatDateRange("2027-02-09", "2027-02-14")!);
    expect(nextLink).toHaveTextContent("You own this trip");
    expect(nextLink).toHaveTextContent("74days to go");
    expect(nextLink.style.getPropertyValue("--tc-edge-l")).toBe("#0b6a78");
    expect(nextLink.style.getPropertyValue("--tc-paper-l")).toBe("#f8f5ee");
    expect(screen.getAllByRole("link", { name: "Open Ridge Walk" })).toHaveLength(1);
    const first = within(panel).getByRole("link", { name: "Open Alpine Loop" });
    expect(first).toHaveAttribute("href", "https://one.test/");
    expect(first).toHaveTextContent(formatDateRange("2026-02-15", "2026-02-21")!);
    expect(first).toHaveTextContent("Ended");
    expect(first).not.toHaveTextContent("Owner"); // the person's own trip needs no label
    expect(first.innerHTML).toContain(">AL<"); // the seal letters, on the trip's own tile
    expect(first.style.getPropertyValue("--tc-edge-l")).toBe("#2a5db0");
    const coast = within(panel).getByRole("link", { name: "Open Coast Weekend" });
    expect(coast).toHaveTextContent("Traveler");
    expect(coast).toHaveTextContent("In 189 days");
    expect(coast.style.getPropertyValue("--tc-edge-d")).toBe("#88c0d0");
    expect(screen.queryByRole("link", { name: "Open Gran Reunion" })).toBeNull(); // the other view's trips are not on the page

    // Following: only the followed trip, without a role label (every trip here is followed).
    fireEvent.click(following);
    const followed = await screen.findByRole("tabpanel", { name: "Following" });
    expect(following).toHaveAttribute("aria-selected", "true");
    const gran = within(followed).getByRole("link", { name: "Open Gran Reunion" });
    expect(gran).toHaveAttribute("href", "https://three.test/");
    expect(gran).toHaveTextContent("Dates to be set");
    expect(gran).not.toHaveTextContent("Follower");
    expect(screen.queryByRole("link", { name: "Open Ridge Walk" })).toBeNull();

    // The arrow keys move between the two, and focus goes with the choice.
    fireEvent.keyDown(following, { key: "ArrowLeft" });
    expect(await screen.findByRole("tabpanel", { name: "My trips" })).toBeInTheDocument();
    expect(going).toHaveFocus();
  });

  it("opens on the view the address names", async () => {
    fakeServer();
    show(data([trip({}), trip({ id: "t3", name: "Gran Reunion", url: "https://three.test/", role: "follower" })]), "/?view=following");
    expect(await screen.findByRole("tabpanel", { name: "Following" })).toHaveTextContent("Gran Reunion");
  });

  it("has no next trip when nothing is ahead", async () => {
    fakeServer();
    show(data([trip({})]));
    await screen.findByRole("region", { name: "My trips" });
    expect(screen.queryByRole("region", { name: "Next up" })).toBeNull();
  });

  it("has no switch when the person has one kind of trip only", async () => {
    fakeServer();
    show(data([trip({ role: "follower" })]));
    await screen.findByRole("region", { name: "Following" });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("region", { name: "My trips" })).toBeNull();
    cleanup();
    show(data([trip({ role: "traveler" })]));
    expect(await screen.findByRole("region", { name: "My trips" })).toHaveTextContent("Traveler");
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("says so when there are no trips, and points to an invitation (or, with trips.create, to starting one)", async () => {
    fakeServer();
    show(data([]));
    expect(await screen.findByText("No trips yet")).toBeInTheDocument();
    expect(screen.getByText(/When someone invites you to a trip/)).toBeInTheDocument();
    cleanup();
    show(data([], [{ grant: "trips.create", max_trips: null }]));
    expect(await screen.findByText(/Start your first trip/)).toBeInTheDocument();
  });

  it("New trip is there only for an account with trips.create, and leads to the setup form", async () => {
    const user = userEvent.setup();
    fakeServer();
    show(data([trip({})]));
    await screen.findByRole("region", { name: "My trips" });
    expect(screen.queryByRole("link", { name: "New trip" })).toBeNull();
    cleanup();
    show(data([trip({})], [{ grant: "platform.admin", max_trips: null }]));
    await screen.findByRole("region", { name: "My trips" });
    expect(screen.queryByRole("link", { name: "New trip" })).toBeNull(); // an admin grant is not a create grant
    cleanup();
    show(data([trip({})], [{ grant: "trips.create", max_trips: 2 }]));
    await user.click(await screen.findByRole("link", { name: "New trip" }));
    expect(await screen.findByRole("heading", { name: "New trip", level: 1 })).toBeInTheDocument();
    expect(await screen.findByText(/^Step 1 of \d+: The trip$/)).toBeInTheDocument();
    // Back to the trips page, from the layout (back.ts), above the page's heading.
    expect(within(screen.getByRole("main")).getAllByRole("link", { name: "Your trips" })[0]).toHaveAttribute("href", "/");
  });

  it("the setup form's address without the grant shows no form, only a way back", async () => {
    const calls = fakeServer();
    show(data([trip({})]), "/new");
    expect(await screen.findByRole("link", { name: "Back to your trips" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Trip name")).toBeNull();
    expect(calls.some((c) => c.url === "/api/portal/new-trip")).toBe(false);
  });

  it("the setup form asks for the first step's answers beside their fields before it goes on, then moves to the next step", async () => {
    fakeServer();
    show(data([trip({})], [{ grant: "trips.create", max_trips: null }]), "/new");
    const name = await screen.findByLabelText("Trip name");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findAllByText("Fill this in.")).toHaveLength(2); // the name and the country, each beside its own field
    expect(screen.getByLabelText("Trip name")).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(name, { target: { value: "Ridge Walk" } });
    fireEvent.change(screen.getByLabelText("Where is it? Country or region"), { target: { value: "Portugal" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText(/^Step 2 of \d+: When$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByLabelText("Trip name")).toHaveValue("Ridge Walk"); // the answers are kept
  });

  // H.13b: the focus moved a frame after the step changed, so keys typed into the new step's first field at once went to the heading.
  it("the setup form moves the focus as the step shows, not a frame later onto a field already being typed in", async () => {
    fakeServer();
    show(data([trip({})], [{ grant: "trips.create", max_trips: null }]), "/new");
    const name = await screen.findByLabelText("Trip name");
    const frames = () => new Promise((r) => setTimeout(r, 60)); // several animation frames
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(document.activeElement).toBe(name); // a refused step: the first field it names, at once
    fireEvent.change(name, { target: { value: "Ridge Walk" } });
    fireEvent.change(screen.getByLabelText("Where is it? Country or region"), { target: { value: "Portugal" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "When", level: 2 })); // the new step's heading, at once
    const first = screen.getByLabelText("First day");
    first.focus();
    await frames();
    expect(document.activeElement).toBe(first);
  });

  it("a trip whose address is being set up is listed without a link, says so, and its owner can ask again", async () => {
    const calls = fakeServer();
    show(data([trip({ id: "t9", name: "Soon", status: "pending_address", url: "http://soon.example.test/" })]));
    const mine = await screen.findByRole("region", { name: "My trips" });
    expect(within(mine).queryByRole("link")).toBeNull();
    expect(within(mine).getByText(/Address being set up/)).toBeInTheDocument();
    fireEvent.click(within(mine).getByRole("button", { name: "Try the address again" }));
    await vi.waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/portal/trips/t9/address")).toBe(true));
  });

  it("lists pending invitations with Accept; accepting adds the trip under My trips", async () => {
    const user = userEvent.setup();
    const calls = fakeServer({ invitations: [{ id: "inv-1", trip_name: "Harbour Days", role: "traveler", invited_by: "Dana", expires_at: "2030-01-10T00:00:00.000Z" }] });
    let current = data([]);
    const router = createMemoryRouter(portalRoutes, { initialEntries: ["/"] });
    render(
      <PortalData load={async () => current}>
        <RouterProvider router={router} />
      </PortalData>,
    );
    const inv = await screen.findByRole("region", { name: "Invitations" });
    expect(inv).toHaveTextContent("Harbour Days");
    expect(inv).toHaveTextContent("Invited by Dana");
    expect(inv).toHaveTextContent("as Traveler");
    current = data([trip({ id: "t9", name: "Harbour Days", role: "traveler", url: "https://harbour.test/" })]);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push({ method: init?.method ?? "GET", url });
      return new Response(JSON.stringify(/accept$/.test(url) ? { ok: true, role: "traveler", url: "https://harbour.test/" } : { invitations: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    await user.click(within(inv).getByRole("button", { name: "Accept" }));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/portal/invitations/inv-1/accept")).toBe(true);
    const mine = await screen.findByRole("region", { name: "My trips" });
    expect(within(mine).getByRole("link", { name: "Open Harbour Days" })).toHaveAttribute("href", "https://harbour.test/");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Invitations" })).toBeNull());
  });

  it("an invitation that can't be accepted says so and stays", async () => {
    const user = userEvent.setup();
    fakeServer({ invitations: [{ id: "inv-2", trip_name: "Old Trip", role: "follower", invited_by: null, expires_at: "2030-01-10T00:00:00.000Z" }] });
    show(data([]));
    const inv = await screen.findByRole("region", { name: "Invitations" });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "x", code: "invitation_unusable" }), { status: 410, headers: { "content-type": "application/json" } }));
    await user.click(within(inv).getByRole("button", { name: "Accept" }));
    expect(await within(inv).findByRole("alert")).toHaveTextContent("can't be used any more");
    expect(within(inv).getByRole("button", { name: "Accept" })).toBeEnabled();
  });

  it("is in Spanish when the page is", async () => {
    document.documentElement.lang = "es-MX";
    fakeServer();
    show(data([trip({}), trip({ id: "t2", role: "follower", name: "Otro" }), trip({ id: "t3", name: "Pronto", dates: { start: "2026-11-28", end: "2026-12-02" } })]));
    const tabs = await screen.findByRole("tablist", { name: "Qué viajes" });
    expect(within(tabs).getByRole("tab", { name: "Mis viajes" })).toHaveAttribute("aria-selected", "true");
    expect(within(tabs).getByRole("tab", { name: "Siguiendo" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir Alpine Loop" })).toHaveTextContent("Terminado");
    const next = screen.getByRole("region", { name: "Próximo viaje" });
    expect(within(next).getByRole("link", { name: "Abrir Pronto" })).toHaveTextContent("1día para salir");
  });
});

describe("the language switch in the header", () => {
  const stubLocation = () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, href: "http://portal.test/admin?x=1", search: "?x=1" });
    return assign;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("switches from the header without opening a menu, saves the choice to the account, then reloads the page in it", async () => {
    const user = userEvent.setup();
    const calls = fakeServer();
    const assign = stubLocation();
    show(data([trip({})]));
    const group = await screen.findByRole("radiogroup", { name: "Language" });
    const account = screen.getByRole("button", { name: /Account/ });
    expect(account).toHaveAttribute("aria-expanded", "false"); // no menu was opened
    expect(within(group).getByRole("radio", { name: "English" })).toBeChecked();
    expect(within(group).getByRole("radio", { name: "Español (México)" })).toHaveAttribute("lang", "es-MX");
    await user.click(within(group).getByRole("radio", { name: "Español (México)" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/admin?x=1&lang=es-MX"));
    expect(calls.filter((c) => c.method === "PUT" && c.url === "/api/portal/prefs")).toEqual([{ method: "PUT", url: "/api/portal/prefs", body: { lang: "es-MX" } }]);
    expect(account).toHaveAttribute("aria-expanded", "false");
  });

  it("changes the page's language even when the save fails, and does nothing for the language already shown", async () => {
    const user = userEvent.setup();
    const calls = fakeServer();
    const assign = stubLocation();
    show(data([trip({})]));
    const group = await screen.findByRole("radiogroup", { name: "Language" });
    await user.click(within(group).getByRole("radio", { name: "English" }));
    expect(calls.some((c) => c.url === "/api/portal/prefs")).toBe(false);
    expect(assign).not.toHaveBeenCalled();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await user.click(within(group).getByRole("radio", { name: "Español (México)" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/admin?x=1&lang=es-MX"));
  });

  it("is in Spanish on a Spanish page, named Idioma, and the account menu no longer holds a language link", async () => {
    const user = userEvent.setup();
    fakeServer();
    document.documentElement.lang = "es-MX";
    show(data([trip({})]));
    const group = await screen.findByRole("radiogroup", { name: "Idioma" });
    expect(within(group).getByRole("radio", { name: "Español (México)" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: /Cuenta/ }));
    expect(screen.queryByRole("link", { name: /English|Español/ })).toBeNull();
    document.documentElement.lang = "en";
  });
});

describe("the account menu", () => {
  it("shows the signed-in email, the admin page only for a platform admin, and signs out", async () => {
    const user = userEvent.setup();
    const calls = fakeServer();
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign, href: "http://portal.test/", search: "" });
    show(data([trip({})], [], "me@example.com"));
    await user.click(await screen.findByRole("button", { name: /Account/ }));
    expect(screen.getByText("Signed in as")).toBeInTheDocument();
    expect(screen.getAllByText("me@example.com").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Admin" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/auth/sign-out")).toBe(true);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    vi.unstubAllGlobals();
    cleanup();
    show(data([trip({})], [{ grant: "platform.admin", max_trips: null }]));
    await user.click(await screen.findByRole("button", { name: /Account/ }));
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
  });

  it("closes on Escape and gives focus back to its button", async () => {
    const user = userEvent.setup();
    fakeServer();
    show(data([trip({})]));
    const button = await screen.findByRole("button", { name: /Account/ });
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
});

describe("the admin page", () => {
  const admin = [{ grant: "platform.admin" as const, max_trips: null }];
  const accounts: AdminAccount[] = [
    { id: "u-me", email: "me@example.com", name: "Me", trips: 2, grants: [...admin, { grant: "trips.create", max_trips: 5 }] },
    { id: "u-b", email: "blair@example.com", name: "Blair", trips: 1, grants: [] },
  ];
  const trips: AdminTrip[] = [
    { id: "t1", hostname: "one.test", name: "Alpine Loop", members: 3, last_backup_at: "2026-12-26T03:00:00.000Z", status: "live", created_at: "2026-11-24T00:00:00.000Z", address_note: null },
    { id: "t2", hostname: "two.test", name: "Coast Weekend", members: 2, last_backup_at: null, status: "live", created_at: "2026-11-25T00:00:00.000Z", address_note: null },
  ];

  it("is closed to an account without platform.admin (the Worker refuses the calls as well)", async () => {
    const calls = fakeServer({ accounts, trips });
    show(data([trip({})], [{ grant: "trips.create", max_trips: null }]), "/admin");
    expect(await screen.findByText("Only a platform admin can do that.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url.startsWith("/api/admin/"))).toEqual([]);
  });

  it("Looks shows each look as the new-trip form does (a preview in its colours), not a list of names (P-F23)", async () => {
    fakeServer({ accounts, trips });
    show(data([], admin, "me@example.com"), "/admin/looks");
    const row = await screen.findByText("Teal and lines");
    await waitFor(() => expect(row.closest("li")?.querySelector('[data-testid="look-card-preview"]')).not.toBeNull());
  });

  it("is a section: the overview links to Trips, People, Looks and the catalogue, each with Back to Admin", async () => {
    fakeServer({ accounts, trips });
    show(data([], admin, "me@example.com"), "/admin");
    const nav = await screen.findByRole("navigation", { name: "Admin sections" });
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/admin/trips", "/admin/people", "/admin/looks", "/admin/catalogue"]);
    fireEvent.click(within(nav).getByRole("link", { name: /People/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "People" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
  });

  it("the overview shows each trip's usage and the total beside the free plan's limits, per trip only", async () => {
    fakeServer({ accounts, trips });
    show(data([], admin, "me@example.com"), "/admin");
    const total = await waitFor(() => {
      const el = document.querySelector('[data-usage="total"]');
      if (!el) throw new Error("no total yet");
      return el as HTMLElement;
    });
    expect(total).toHaveTextContent("2.5 MB of 5 GB");
    expect(total).toHaveTextContent("321 of 100,000 a day");
    expect(total).toHaveTextContent("3 runs, 42 min");
    expect(total).toHaveTextContent("Busiest day, last 30 days"); // the label says its unit (roadmap D.14, P-F27)
    const one = document.querySelector('[data-usage="t1"]') as HTMLElement;
    expect(one).toHaveTextContent("Alpine Loop");
    expect(one).toHaveTextContent("1.2 MB in 12 files");
  });

  it("lists accounts (email, trips, grants) on People, and every trip on Trips (id, address, members, last backup), each opening its own page", async () => {
    fakeServer({ accounts, trips });
    show(data([], admin, "me@example.com"), "/admin/people");
    const acc = await screen.findByRole("region", { name: "Accounts" });
    expect(await within(acc).findByText("blair@example.com")).toBeInTheDocument();
    expect(acc).toHaveTextContent("Create trips (5)");
    expect(acc).toHaveTextContent("(you)");
    // Each row names its trips with the role on each, and says "No extra permissions", never a bare "None" (roadmap D.14, P-F28).
    const blair = acc.querySelector('[data-account="u-b"]') as HTMLElement;
    expect(blair).toHaveTextContent("Alpine Loop (Traveler)");
    expect(blair).toHaveTextContent("No extra permissions");
    expect(acc).not.toHaveTextContent(/\bNone\b/);
    cleanup();
    show(data([], admin, "me@example.com"), "/admin/trips");
    const tr = await screen.findByRole("region", { name: "Trips" });
    await within(tr).findByText("Alpine Loop");
    expect(tr).toHaveTextContent("one.test");
    expect(tr).toHaveTextContent("Not yet"); // no backup yet for the second trip
    expect(within(tr).getByRole("link", { name: "Manage Alpine Loop" })).toHaveAttribute("href", "/admin/trips/t1");
    expect(within(tr).queryAllByRole("button")).toEqual([]); // nothing destructive on the list
  });

  const detail: AdminTripDetail = {
    id: "t1",
    hostname: "one.test",
    url: "https://one.test/",
    status: "live",
    address_note: null,
    settings: { name: "Alpine Loop", shortName: "Alpine", dates: { start: "2027-02-08", end: "2027-02-14" }, timeZone: "Europe/Paris", currency: { code: "EUR", symbol: "€" }, languages: ["en"] },
    look: look("#2a5db0", "AL"),
    theme_id: "teal",
    members: [{ user_id: "u-b", name: "Blair", role: "owner" }],
    changes: [],
    life: "active",
    archived_at: null,
    archive_after_days: null,
    archive_default_days: 90,
    archive_due: "2027-05-22",
    deletion: null,
  };

  it("a trip's page: archiving asks first; deleting is only offered for an archived trip, kept apart, and needs its name typed", async () => {
    const calls = fakeServer({ accounts, trips, detail });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    expect(await screen.findByText(/It becomes read-only on/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete the trip" })).toBeNull(); // active: no delete at all
    fireEvent.click(screen.getByRole("button", { name: "Archive now" }));
    expect(calls.some((c) => c.url.endsWith("/archive"))).toBe(false);
    expect(within(screen.getByRole("group", { name: "Archive this trip now?" })).getByRole("button", { name: "Cancel" })).toHaveFocus();
    cleanup();

    const calls2 = fakeServer({ accounts, trips, detail: { ...detail, life: "archived", archived_at: "2027-05-22T00:00:00.000Z", archive_due: null } });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    const del = await screen.findByRole("button", { name: "Delete the trip" });
    expect(del).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type the trip's name, Alpine Loop, to delete it"), { target: { value: "alpine loop" } });
    expect(del).toBeDisabled(); // the name exactly
    fireEvent.change(screen.getByLabelText("Type the trip's name, Alpine Loop, to delete it"), { target: { value: "Alpine Loop" } });
    expect(del).toBeEnabled();
    fireEvent.click(del);
    await waitFor(() => expect(calls2.find((c) => c.url === "/api/admin/trips/t1/delete")?.body).toEqual({ confirm_name: "Alpine Loop" }));
  });

  it("while a delete is under way Restore is not offered and the page says why; a delete right after archiving says to wait (Q.2)", async () => {
    const archivedTrip = { ...detail, life: "archived" as const, archived_at: "2027-05-22T00:00:00.000Z", archive_due: null };
    fakeServer({ accounts, trips, detail: { ...archivedTrip, deletion: { stage: "export_files", last_error: null, export_expires_at: null } } });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    expect(await screen.findByText("This trip is being deleted, so it can't be restored.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    cleanup();

    fakeServer({ accounts, trips, detail: archivedTrip, remove: { status: 409, body: { error: "x", code: "archive_settling" } } });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Type the trip's name, Alpine Loop, to delete it"), { target: { value: "Alpine Loop" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete the trip" }));
    expect(await screen.findByText("The trip was archived less than a minute ago. Wait a minute, then delete it.")).toBeInTheDocument();
  });

  it("a trip's own page sends only what changed, through the settings route, and names a field the Worker refused", async () => {
    const calls = fakeServer({ accounts, trips, detail, settings: (b) => (b.timeZone ? { status: 400, body: { error: "x", code: "invalid", fields: { timeZone: "an IANA time zone" } } } : { status: 200, body: { ...detail, settings: { ...detail.settings, ...b } } }) });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    expect(await screen.findByRole("heading", { level: 1, name: "Alpine Loop" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Trips" })).toHaveAttribute("href", "/admin/trips"); // Back
    expect(screen.getByText("Blair")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save settings" });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Alpine Loop Two" } });
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toHaveTextContent("Settings saved.");
    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Alpine Loop Two" });
    // Time zone and currency are lists, as in the new-trip form (roadmap D.14, P-F25); the trip's own value is chosen.
    const zone = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(zone.tagName).toBe("SELECT");
    expect(zone.value).toBe("Europe/Paris");
    const currency = screen.getByLabelText("Currency") as HTMLSelectElement;
    expect(currency.tagName).toBe("SELECT");
    expect(currency.value).toBe("EUR");
    // Here the fake server refuses any time zone, to show the field it names is marked.
    fireEvent.change(zone, { target: { value: "UTC" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the time zone.");
    expect(screen.getByLabelText("Time zone")).toHaveAttribute("aria-invalid", "true");
    expect(calls.filter((c) => c.method === "PATCH").at(-1)?.body).toEqual({ timeZone: "UTC" });
  });

  it("a trip's own page: a new currency from the list brings its symbol, and only the currency is sent", async () => {
    const calls = fakeServer({ accounts, trips, detail, settings: (b) => ({ status: 200, body: { ...detail, settings: { ...detail.settings, ...b } } }) });
    show(data([], admin, "me@example.com"), "/admin/trips/t1");
    const currency = (await screen.findByLabelText("Currency")) as HTMLSelectElement;
    const other = [...currency.options].map((o) => o.value).find((v) => v !== "EUR")!;
    fireEvent.change(currency, { target: { value: other } });
    expect((screen.getByLabelText("Symbol") as HTMLInputElement).value).not.toBe("€");
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ currency: { code: other } }));
  });

  it("People: changes a role at once, and removes from a trip or turns an account off only after a question", async () => {
    const calls = fakeServer({ accounts, trips, off: () => ({ status: 409, body: { error: "x", code: "last_owner" } }) });
    show(data([], admin, "me@example.com"), "/admin/people");
    fireEvent.click(await screen.findByRole("button", { name: "Permissions for blair@example.com" }));
    fireEvent.change(screen.getByLabelText("Role on Alpine Loop"), { target: { value: "follower" } });
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")).toEqual({ method: "PATCH", url: "/api/admin/trips/t1/members/u-b", body: { role: "follower" } }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from Alpine Loop" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const q = screen.getByRole("group", { name: "Remove blair@example.com from Alpine Loop?" });
    expect(within(q).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(q).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/admin/trips/t1/members/u-b")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(calls.some((c) => c.url.endsWith("/off"))).toBe(false);
    fireEvent.click(within(screen.getByRole("group", { name: "Turn off blair@example.com?" })).getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("They are the last owner of a trip. Make someone else an owner of it first.")).toBeInTheDocument();
  });

  it("lists a trip waiting for its address with its age, checks it, and marks it attached only after a confirmation", async () => {
    const user = userEvent.setup();
    const waiting: AdminTrip = { id: "t3", hostname: "soon.test", name: "Soon", members: 1, last_backup_at: null, status: "pending_address", created_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), address_note: "not_configured" };
    const calls = fakeServer({ accounts, trips: [...trips, waiting] });
    show(data([], admin, "me@example.com"), "/admin/trips");
    const region = await screen.findByRole("region", { name: "Waiting for an address" });
    expect(await within(region).findByText("soon.test")).toBeInTheDocument();
    expect(region).toHaveTextContent("made 5 hours ago");
    expect(within(region).queryByText("one.test")).toBeNull(); // live trips are not listed here

    await user.click(within(region).getByRole("button", { name: "Check the address" }));
    expect(await within(region).findByRole("alert")).toHaveTextContent("does not reach this service yet");
    expect(calls.some((c) => c.url === "/api/admin/trips/t3/address/check" && c.method === "POST")).toBe(true);

    await user.click(within(region).getByRole("button", { name: "Mark as attached" }));
    expect(calls.some((c) => c.url.endsWith("/address/attached"))).toBe(false); // nothing is sent before the confirmation
    await user.click(await within(region).findByRole("button", { name: "Yes, mark as attached" }));
    expect(await within(region).findByRole("status")).toHaveTextContent("Marked as attached");
    expect(calls.find((c) => c.url === "/api/admin/trips/t3/address/attached")?.body).toEqual({ confirm: true });
  });

  it("grants trips.create with a limit, then revokes it only after a confirmation", async () => {
    const user = userEvent.setup();
    const calls = fakeServer({ accounts, trips });
    show(data([], admin, "me@example.com"), "/admin/people");
    await user.click(await screen.findByRole("button", { name: "Permissions for blair@example.com" }));
    const create = screen.getAllByText("Create trips").map((el) => el.closest("div.grid")).find(Boolean) as HTMLElement;
    await user.type(within(create).getByLabelText("Most trips"), "3");
    await user.click(within(create).getByRole("button", { name: "Grant" }));
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ grant: "trips.create", max_trips: 3 });
    expect(await within(create).findByRole("status")).toHaveTextContent("Granted Create trips to blair@example.com.");
    // Revoking asks first: nothing is sent until the question is answered.
    await user.click(within(create).getByRole("button", { name: "Revoke" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const question = within(create).getByRole("group", { name: "Revoke Create trips from blair@example.com?" });
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await user.click(within(create).getByRole("button", { name: "Revoke" }));
    await user.click(within(create).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/admin/accounts/u-b/grants?grant=trips.create")).toBe(true));
  });

  it("shows the API's refusal to revoke the last platform admin, clearly, and keeps the grant", async () => {
    const user = userEvent.setup();
    fakeServer({ accounts, trips, revoke: () => ({ status: 409, body: { error: "That is the last platform admin: grant it to someone else first" } }) });
    show(data([], admin, "me@example.com"), "/admin/people");
    await user.click(await screen.findByRole("button", { name: "Permissions for me@example.com" }));
    const row = screen.getAllByText("Platform admin").map((el) => el.closest("div.grid")).find(Boolean) as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Revoke" }));
    const question = within(row).getByRole("group");
    await user.click(within(question).getByRole("button", { name: "Revoke" }));
    expect(await within(row).findByRole("alert")).toHaveTextContent("That's the last platform admin. Grant it to someone else first.");
    expect(within(row).getByRole("button", { name: "Revoke" })).toBeInTheDocument(); // still held
  });
});
