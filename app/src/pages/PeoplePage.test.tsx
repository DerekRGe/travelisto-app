// @vitest-environment jsdom
/**
 * The People page by role (roadmap 2.3, 2.6): what an owner and a traveler each see and are offered, the follower approval on and off,
 * the invitation link when email can't be sent, and the offline message. The Worker is a stand-in `fetch`: what it enforces is proved in
 * worker/accounts.test.ts and worker/family.test.ts. A follower cannot open this page at all (TravelersOnly, and the Worker refuses them
 * /api/trip/*): that is the app/router's gate, covered with the other travelers-only pages.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FamilyMember, FamilyState } from "@/shared/api";
import type { Invitation, Member } from "@/lib/members";
import { installFixtureSettings } from "@/test/trip-settings";

const who = vi.hoisted(() => ({ me: { name: "Alex", admin: true } as { name: string; admin: boolean }, connection: "online" as "online" | "offline", clear: false, refresh: vi.fn(async () => {}) }));
vi.mock("@/lib/people", async (orig) => ({
  ...(await orig<typeof import("@/lib/people")>()),
  usePeople: () => ({ me: who.me, isTraveler: true, isFamily: false, connection: who.connection, accountGeneration: 0, refresh: who.refresh } satisfies PeopleData),
  useOptionalPeople: () => ({ isFamily: false, viewer: { switches: { "clear-pages": who.clear } } }) as unknown as PeopleData,
} satisfies PeopleMock));

import PeoplePage from "./PeoplePage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const member = (name: string, role: Member["role"], over: Partial<Member> = {}): Member => ({ user_id: `u-${name}`, name, role, added_by: null, ...over });
const MEMBERS: Member[] = [member("Alex", "owner"), member("Blair", "traveler"), member("Casey", "traveler"), member("Mum", "follower", { added_by: "Blair" })];
const inv = (id: string, name: string, role: Invitation["role"], by: string | null): Invitation => ({ id, email: `${name.toLowerCase()}@example.com`, role, display_name: name, invited_by: by, created_at: "2026-12-25T00:00:00Z", expires_at: "2027-01-01T00:00:00Z", status: "pending" });
const INVITATIONS: Invitation[] = [inv("i1", "Dana", "traveler", "Alex"), inv("i2", "Fern", "follower", "Blair"), inv("i3", "Gus", "follower", "Alex")];
const fam = (id: string, name: string, status: FamilyMember["status"], by: string): FamilyMember => ({ id, email: `${name.toLowerCase()}@example.com`, name, status, added_by: by, approved_by: status === "active" ? "Alex" : null, approved_at: null, created_at: "t", updated_at: "t" });

interface Server {
  members: Member[];
  invitations: Invitation[];
  family: FamilyMember[];
  fail?: (method: string, url: string) => Response | undefined;
}
let server: Server;
let calls: { method: string; url: string; body?: any }[];

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  installFixtureSettings();
  who.me = { name: "Alex", admin: true };
  who.connection = "online";
  who.clear = false;
  server = { members: structuredClone(MEMBERS), invitations: structuredClone(INVITATIONS), family: [fam("f1", "Mum", "active", "Blair"), fam("f2", "Pat", "pending", "Casey")] };
  calls = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const failed = server.fail?.(method, url);
    if (failed) return failed;
    // Owners are sent addresses, travelers are not (the Worker's rule).
    if (url === "/api/trip/members") return json({ members: server.members.map((m) => (who.me.admin ? { ...m, email: `${m.name.toLowerCase()}@example.com` } : m)) });
    if (url === "/api/trip/invitations" && method === "GET") return json({ invitations: server.invitations });
    if (url === "/api/trip/invitations" && method === "POST") return json({ id: "new", link: "https://trip.test/invite/abc", expires_at: "2027-01-25T00:00:00Z", email: body.email, role: body.role, name: body.name, emailed: true });
    if (/^\/api\/trip\/invitations\/[^/]+$/.test(url) && method === "DELETE") return json({ ok: true });
    if (/^\/api\/trip\/members\/[^/]+$/.test(url)) return json({ ok: true });
    if (url === "/api/family" && method === "GET") return json({ members: server.family, events: [], cap: 8, access: { connected: true } } satisfies FamilyState);
    if (url === "/api/family" && method === "POST") return json({ ...fam("f9", body.name, who.me.admin ? "active" : "pending", who.me.name), invite: { lang: "en", subject: "s", text: "the invite text", link: "https://trip.test/invite/f", emailed: true } });
    if (/^\/api\/family\/[^/]+\/invite$/.test(url) && method === "POST") return json({ lang: "en", subject: "s", text: "a fresh message", link: "https://trip.test/invite/g" });
    return json({ error: `not stubbed: ${method} ${url}` }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const show = async () => {
  render(
    <MemoryRouter>
      <PeoplePage />
    </MemoryRouter>,
  );
  await screen.findByRole("region", { name: "Owners" });
};
const group = (name: string) => screen.getByRole("region", { name });
const row = (name: string) => screen.getByText(name, { selector: "span.font-semibold" }).closest("li") as HTMLElement;

describe("People as an owner", () => {
  it("groups everyone as Owners, Travelers and Followers, says each role once (no badge), and shows addresses", async () => {
    await show();
    expect(within(group("Owners")).getByText("Alex")).toBeInTheDocument();
    expect(within(group("Travelers")).getAllByRole("listitem")).toHaveLength(2);
    expect(within(group("Followers")).getByText("Mum")).toBeInTheDocument();
    // The heading names the role; the row's only other mention is the owner's role select (roadmap D.14, O-F20).
    expect(within(row("Blair")).queryByText("Traveler", { selector: "span" })).toBeNull();
    expect(within(row("Mum")).queryByText("Follower", { selector: "span" })).toBeNull();
    expect((within(row("Blair")).getByLabelText("Role for Blair") as HTMLSelectElement).value).toBe("traveler");
    expect(within(row("Blair")).getByText("blair@example.com")).toBeInTheDocument();
    expect(within(row("Alex")).getByText("(you)")).toBeInTheDocument();
  });

  it("offers all three roles to invite, and sends a traveler or owner invitation with the link to copy", async () => {
    await show();
    const form = screen.getByRole("form", { name: "Invite someone" });
    const roles = within(form).getByLabelText("Role") as HTMLSelectElement;
    expect([...roles.options].map((o) => o.textContent)).toEqual(["Owner", "Traveler", "Follower"]);
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.change(within(form).getByLabelText("Email they'll sign in with"), { target: { value: "dana@example.com" } });
    fireEvent.change(roles, { target: { value: "traveler" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send invitation" }));
    const card = await screen.findByRole("region", { name: "Invitation for Dana" });
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/trip/invitations")?.body).toMatchObject({ email: "dana@example.com", name: "Dana", role: "traveler" });
    expect(within(card).getByLabelText("Invitation link")).toHaveValue("https://trip.test/invite/abc");
    expect(within(card).getByRole("status")).toHaveTextContent("Invitation sent to Dana.");
  });

  it("inviting a follower goes through the follower list (its cap and approval), not a direct invitation", async () => {
    await show();
    const form = screen.getByRole("form", { name: "Invite someone" });
    fireEvent.change(within(form).getByLabelText("Role"), { target: { value: "follower" } });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Rae" } });
    fireEvent.change(within(form).getByLabelText("Email they'll sign in with"), { target: { value: "rae@example.com" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send invitation" }));
    await screen.findByText("the invite text", { selector: "textarea" }).catch(() => screen.findByDisplayValue("the invite text"));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/family")).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/trip/invitations")).toBe(false);
  });

  it("when the email can't be sent the invitation still exists: the link is shown to copy, never reported as sent", async () => {
    server.fail = (m, u) => (m === "POST" && u === "/api/trip/invitations" ? new Response(JSON.stringify({ error: "Couldn't send the invitation email. Try again.", code: "send_failed", id: "x", link: "https://trip.test/invite/zzz", expires_at: "2027-01-25T00:00:00Z", email: "dana@example.com", role: "traveler", name: "Dana", emailed: false }), { status: 502 }) : undefined);
    await show();
    const form = screen.getByRole("form", { name: "Invite someone" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.change(within(form).getByLabelText("Email they'll sign in with"), { target: { value: "dana@example.com" } });
    fireEvent.change(within(form).getByLabelText("Role"), { target: { value: "traveler" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send invitation" }));
    const card = await screen.findByRole("region", { name: "Invitation for Dana" });
    expect(within(card).getByRole("alert")).toHaveTextContent("We couldn't send the email");
    expect(within(card).getByLabelText("Invitation link")).toHaveValue("https://trip.test/invite/zzz");
    expect(screen.queryByText("Invitation sent to Dana.")).toBeNull();
  });

  it("an owner can change a role or remove someone, after a question; the only owner is locked with the reason", async () => {
    await show();
    const blair = row("Blair");
    fireEvent.change(within(blair).getByLabelText("Role for Blair"), { target: { value: "owner" } });
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ url: "/api/trip/members/u-Blair", body: { role: "owner" } }));
    fireEvent.click(within(row("Casey")).getByRole("button", { name: "Remove Casey" }));
    expect(calls.some((c) => c.method === "DELETE" && c.url.includes("u-Casey"))).toBe(false);
    fireEvent.click(within(row("Casey")).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(row("Casey")).getByRole("button", { name: "Remove Casey" }));
    fireEvent.click(within(row("Casey")).getByRole("button", { name: /^Remove$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/trip/members/u-Casey")).toBe(true));
  });

  it("an owner changes their own name or anyone's; the Worker's refusal (a name already taken) shows in the row", async () => {
    await show();
    fireEvent.click(within(row("Alex")).getByRole("button", { name: "Change the name of Alex" }));
    fireEvent.change(within(row("Alex")).getByLabelText("Name shown on this trip"), { target: { value: "  Alexandra " } });
    fireEvent.click(within(row("Alex")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")).toMatchObject({ url: "/api/trip/members/u-Alex", body: { display_name: "Alexandra" } }));
    await waitFor(() => expect(who.refresh).toHaveBeenCalled()); // my own name is shown all over the app
    server.fail = (method) => (method === "PATCH" ? new Response(JSON.stringify({ error: "That name is already taken on this trip" }), { status: 409, headers: { "content-type": "application/json" } }) : undefined);
    fireEvent.click(within(row("Blair")).getByRole("button", { name: "Change the name of Blair" }));
    fireEvent.change(within(row("Blair")).getByLabelText("Name shown on this trip"), { target: { value: "Casey" } });
    fireEvent.click(within(row("Blair")).getByRole("button", { name: "Save" }));
    expect(await within(row("Blair")).findByRole("alert")).toHaveTextContent("already taken");
  });

  it("locks the only owner: no demoting or removing them, and says why", async () => {
    await show();
    const alex = row("Alex");
    expect(within(alex).getByLabelText("Role for Alex")).toBeDisabled();
    expect(within(alex).queryByRole("button", { name: "Remove Alex" })).toBeNull();
    expect(within(alex).getByText(/The only owner/)).toBeInTheDocument();
  });

  it("shows the Worker's refusal in the row when it still refuses (a second owner removed at the same moment)", async () => {
    server.fail = (m, u) => (m === "PATCH" && u.includes("u-Alex") ? new Response(JSON.stringify({ error: "A trip needs at least one owner" }), { status: 409 }) : undefined);
    server.members.push(member("Dana", "owner"));
    await show();
    fireEvent.change(within(row("Alex")).getByLabelText("Role for Alex"), { target: { value: "traveler" } });
    expect(await within(row("Alex")).findByRole("alert")).toHaveTextContent("A trip needs at least one owner");
  });

  it("lists invitations sent with Send again and Withdraw for every one; a fresh link replaces the old", async () => {
    await show();
    const list = screen.getByRole("region", { name: "Invitations sent" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(within(list).getByRole("button", { name: "Send Dana a new link" }));
    await screen.findByRole("region", { name: "Invitation for Dana" });
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/trip/invitations")[0].body).toMatchObject({ email: "dana@example.com", role: "traveler", name: "Dana" });
    fireEvent.click(within(list).getByRole("button", { name: "Withdraw the invitation for Fern" }));
    expect(calls.some((c) => c.method === "DELETE")).toBe(false); // asks first
    fireEvent.click(within(list).getByRole("button", { name: /^Withdraw$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/trip/invitations/i2")).toBe(true));
  });

  it("with approval on, a follower waiting for another traveler's approval is listed; an owner's own additions need none", async () => {
    await show();
    const waiting = screen.getByRole("region", { name: "Waiting for approval" });
    expect(within(waiting).getByText("Pat")).toBeInTheDocument();
    expect(within(waiting).getByRole("button", { name: "Approve" })).toBeInTheDocument();
    // The note says only what happens to this invitation: an owner's follower signs in at once (roadmap D.14, O-F22).
    expect(screen.getByText("Followers can sign in right away, with a code sent to their email.")).toBeInTheDocument();
    expect(screen.queryByText(/Owners invite any role/)).toBeNull();
  });

  it("with followerApproval none, no approval step is shown and the form says followers can sign in right away", async () => {
    installFixtureSettings({ followerApproval: "none" });
    who.me = { name: "Blair", admin: false };
    server.family = [fam("f1", "Mum", "active", "Blair")];
    await show();
    expect(screen.queryByRole("region", { name: "Waiting for approval" })).toBeNull();
    expect(screen.getByText("Followers can sign in right away, with a code sent to their email.")).toBeInTheDocument();
  });
});

describe("People as a traveler", () => {
  beforeEach(() => {
    who.me = { name: "Blair", admin: false };
  });

  it("can invite followers only: no role choice, no addresses, no role or remove controls on others", async () => {
    await show();
    const form = screen.getByRole("form", { name: "Invite someone" });
    expect(within(form).queryByLabelText("Role")).toBeNull();
    expect(screen.getByText("Followers need another traveler's approval before they can sign in. The invitation is sent once they approve.")).toBeInTheDocument();
    expect(screen.queryByText("casey@example.com")).toBeNull();
    expect(screen.queryByLabelText(/^Role for /)).toBeNull();
    expect(within(row("Casey")).queryByRole("button")).toBeNull();
    expect(within(row("Alex")).queryByRole("button")).toBeNull();
  });

  it("a traveler can change their own name and nobody else's", async () => {
    who.me = { name: "Blair", admin: false };
    await show();
    expect(within(row("Blair")).getByRole("button", { name: "Change the name of Blair" })).toBeInTheDocument();
    expect(within(row("Casey")).queryByRole("button", { name: /Change the name/ })).toBeNull();
    expect(within(row("Alex")).queryByRole("button", { name: /Change the name/ })).toBeNull();
  });

  it("keeps what the follower list gave: the traveler who added a follower can show their invite, edit and remove them", async () => {
    await show();
    const mum = row("Mum");
    fireEvent.click(within(mum).getByRole("button", { name: "Invite message for Mum" }));
    expect(await screen.findByText(/a fresh message/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/family/f1/invite").map((c) => c.method)).toEqual(["POST"]);
    expect(within(mum).getByRole("button", { name: "Edit Mum" })).toBeInTheDocument();
    fireEvent.click(within(mum).getByRole("button", { name: "Remove Mum" }));
    fireEvent.click(within(mum).getByRole("button", { name: /^Remove$/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/family/f1")).toBe(true));
    expect(calls.some((c) => c.url.startsWith("/api/trip/members/"))).toBe(false); // a traveler never calls the owner's route
  });

  it("offers Send again only for a follower's invitation, and Withdraw only for their own", async () => {
    await show();
    const list = screen.getByRole("region", { name: "Invitations sent" });
    expect(within(list).queryByRole("button", { name: "Send Dana a new link" })).toBeNull(); // a traveler invitation: an owner's to resend
    expect(within(list).getByRole("button", { name: "Send Fern a new link" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Send Gus a new link" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Withdraw the invitation for Fern" })).toBeInTheDocument(); // sent by Blair
    expect(within(list).queryByRole("button", { name: "Withdraw the invitation for Gus" })).toBeNull(); // sent by Alex
    expect(within(list).queryByRole("button", { name: "Withdraw the invitation for Dana" })).toBeNull();
  });

  it("a traveler approves the follower another traveler added, never their own", async () => {
    await show();
    const waiting = screen.getByRole("region", { name: "Waiting for approval" });
    expect(within(waiting).getByRole("button", { name: "Approve" })).toBeInTheDocument(); // Pat was added by Casey
    cleanup();
    server.family = [fam("f2", "Pat", "pending", "Blair")];
    await show();
    expect(within(screen.getByRole("region", { name: "Waiting for approval" })).queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("People offline", () => {
  it("says it needs a connection and loads nothing, so nothing could be queued", async () => {
    who.connection = "offline";
    render(
      <MemoryRouter>
        <PeoplePage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("People needs a connection")).toBeInTheDocument();
    expect(calls).toEqual([]);
    expect(screen.queryByRole("form", { name: "Invite someone" })).toBeNull();
  });

  it("an invitation sent as the connection drops says so and is not kept", async () => {
    await show();
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    const form = screen.getByRole("form", { name: "Invite someone" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.change(within(form).getByLabelText("Email they'll sign in with"), { target: { value: "dana@example.com" } });
    fireEvent.change(within(form).getByLabelText("Role"), { target: { value: "traveler" } });
    fireEvent.click(within(form).getByRole("button", { name: "Send invitation" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("You're offline. Invitations are sent when you're online, so nothing was sent.");
    expect(localStorage.getItem("trip-write-queue")).toBeNull();
  });
});

describe("with `clear-pages`: the page is who is on the trip, and the form opens from the header", () => {
  it("starts closed, opens in its first box, and sends the invitation", async () => {
    who.clear = true;
    render(<MemoryRouter><main><PeoplePage /></main></MemoryRouter>);
    await screen.findByRole("region", { name: "Owners" });
    expect(screen.queryByRole("form", { name: "Invite someone" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Invite someone" }));
    const form = within(screen.getByRole("form", { name: "Invite someone" }));
    expect(form.getByLabelText("Name")).toHaveFocus();
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "Dee" } });
    fireEvent.change(form.getByLabelText("Email they'll sign in with"), { target: { value: "dee@example.com" } });
    fireEvent.change(form.getByLabelText("Role"), { target: { value: "traveler" } });
    fireEvent.click(form.getByRole("button", { name: "Send invitation" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.url === "/api/trip/invitations")?.body).toMatchObject({ name: "Dee", role: "traveler" }));
  });
});
