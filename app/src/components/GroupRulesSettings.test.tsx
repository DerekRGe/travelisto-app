// @vitest-environment jsdom
/** Settings → Group rules: Alex picks the rules and applies them in one step; other travelers read them; family don't see the panel. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ people: {} as PeopleData, api: vi.fn(), refresh: vi.fn(), pastDays: false }));
vi.mock("@/lib/people", () => ({ usePeople: () => m.people } satisfies PeopleMock));
vi.mock("@/lib/people-api", () => ({ api: m.api }));
vi.mock("@/lib/switches", () => ({ useSwitch: () => m.pastDays }));
vi.mock("@/lib/track", () => ({ track: vi.fn() }));

import { GroupRulesSettings } from "./GroupRulesSettings";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const rules = { proposal_rule: "majority" as const, stop_edits: "any" as const, after_trip: "admin" as const };
beforeEach(() => {
  m.api.mockReset().mockResolvedValue({ ...rules, proposal_rule: "everyone" });
  m.refresh.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
  m.pastDays = false;
});
afterEach(cleanup);

describe("GroupRulesSettings", () => {
  const alex = (online = true) => ({ isTraveler: true, online, viewer: { name: "Alex", admin: true }, state: { group_rules: rules }, refresh: m.refresh });

  it("shows one row per rule with the choice in force, and no choices until a row is opened", () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("With a majority");
    expect(screen.getByTestId("group-rule-stop_edits").textContent).toBe("Any trip day");
    expect(screen.getByTestId("group-rule-after_trip").textContent).toBe("Only the trip owner can edit");
    expect(screen.queryByRole("radio")).toBeNull();
  });

  const open = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
  const choose = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));

  it("a pick changes nothing until Apply changes: the picks wait, are sent in one write, then the rules are refreshed (roadmap D.16, F6)", async () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
    open(/Proposals pass/);
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect((screen.getByRole("radio", { name: /With a majority/ }) as HTMLInputElement).checked).toBe(true);
    choose(/When everyone approves/);
    // Shown as picked, said to be not applied, and nothing sent.
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("When everyone approves");
    expect(screen.getByRole("status")).toHaveTextContent("Not applied yet.");
    open(/After the trip/);
    choose(/Locked for everyone/);
    expect(m.api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(m.refresh).toHaveBeenCalled());
    expect(m.api).toHaveBeenCalledTimes(1);
    expect(m.api).toHaveBeenCalledWith("PUT", "/api/group-rules", { proposal_rule: "everyone", after_trip: "locked" });
    expect(await screen.findByText("Applied for everyone.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
  });

  it("Cancel drops the picks and sends nothing", () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    open(/Changing a day's stops/);
    choose(/Today and tomorrow only/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("group-rule-stop_edits").textContent).toBe("Any trip day");
    expect((screen.getByRole("radio", { name: /Any trip day/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
    expect(m.api).not.toHaveBeenCalled();
  });

  it("picking the rule in force again leaves nothing to apply", () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    open(/Proposals pass/);
    choose(/Unless someone objects/);
    choose(/With a majority/);
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
  });

  it("a failed write says so, keeps the picks, and Apply changes sends them again", async () => {
    m.people = alex();
    m.api.mockRejectedValueOnce(new Error("offline"));
    render(<GroupRulesSettings />);
    open(/Proposals pass/);
    choose(/When everyone approves/);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't apply the changes. Nothing was changed. Try again.");
    expect(m.refresh).not.toHaveBeenCalled();
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("When everyone approves");
    expect((screen.getByRole("radio", { name: /When everyone approves/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByText("Applied for everyone.")).toBeInTheDocument();
    expect(m.api).toHaveBeenCalledTimes(2);
    expect(m.api).toHaveBeenLastCalledWith("PUT", "/api/group-rules", { proposal_rule: "everyone" });
  });

  it("pressing Apply changes twice sends one write, and nothing can be picked or cancelled while it is on its way", async () => {
    m.people = alex();
    let answer: (v: unknown) => void = () => {};
    m.api.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    render(<GroupRulesSettings />);
    open(/Proposals pass/);
    choose(/When everyone approves/);
    const apply = screen.getByRole("button", { name: "Apply changes" });
    fireEvent.click(apply);
    fireEvent.click(apply);
    expect(await screen.findByRole("button", { name: "Applying…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect((screen.getByRole("radio", { name: /With a majority/ }) as HTMLInputElement).disabled).toBe(true);
    answer({});
    expect(await screen.findByText("Applied for everyone.")).toBeInTheDocument();
    expect(m.api).toHaveBeenCalledTimes(1);
  });

  it("leaving the page keeps the picks, still not applied, for coming back; Cancel then forgets them", () => {
    m.people = alex();
    const first = render(<GroupRulesSettings />);
    open(/Proposals pass/);
    choose(/When everyone approves/);
    first.unmount();
    const second = render(<GroupRulesSettings />);
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("When everyone approves");
    expect(screen.getByRole("status")).toHaveTextContent("Not applied yet.");
    expect(m.api).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    second.unmount();
    render(<GroupRulesSettings />);
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("With a majority");
    expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
  });

  it("opening another rule closes the first; the after-trip rule has its two choices", () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    open(/Changing a day's stops/);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    open(/After the trip/);
    expect(screen.getAllByRole("radio")).toHaveLength(2);
  });

  it("with past days open (switch), the rule is a lock on them, off by default, and the owner turns it on", async () => {
    m.pastDays = true;
    m.people = alex();
    render(<GroupRulesSettings />);
    expect(screen.getByTestId("group-rule-after_trip").textContent).toBe("Any of you can correct them");
    open(/Past days/);
    choose(/Locked/);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(m.api).toHaveBeenCalledWith("PUT", "/api/group-rules", { after_trip: "locked" }));
  });

  it("offline, the administrator can't change them", () => {
    m.people = alex(false);
    render(<GroupRulesSettings />);
    fireEvent.click(screen.getByRole("button", { name: /Proposals pass/ }));
    expect((screen.getByRole("radio", { name: /When everyone approves/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/You're offline/)).toBeTruthy();
  });

  it("the owner is told the rules are everyone's before changing one", () => {
    m.people = alex();
    render(<GroupRulesSettings />);
    expect(screen.getByText(/Changes apply to everyone on this trip\./)).toBeTruthy();
  });

  it("another traveler sees the same rows with the choices in force, and nothing to open or change", () => {
    m.people = { isTraveler: true, online: true, viewer: { name: "Blair" }, state: { group_rules: { proposal_rule: "no-objection", stop_edits: "near", after_trip: "locked" } } };
    render(<GroupRulesSettings />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("Unless someone objects");
    expect(screen.getByTestId("group-rule-stop_edits").textContent).toBe("Today and tomorrow only");
    expect(screen.getByTestId("group-rule-after_trip").textContent).toBe("Locked for everyone");
    expect(screen.getByText("The trip owner sets these rules.")).toBeTruthy();
  });

  it("before /api/state has loaded, /api/me's copy is used", () => {
    m.people = { isTraveler: true, online: true, viewer: { name: "Casey", group_rules: { proposal_rule: "everyone", stop_edits: "any" } }, state: null };
    render(<GroupRulesSettings />);
    expect(screen.getByTestId("group-rule-proposal_rule").textContent).toBe("When everyone approves");
  });

  it("family don't see it", () => {
    m.people = { isTraveler: false, isFamily: true, viewer: { name: "Mum", role: "family" }, state: null };
    const { container } = render(<GroupRulesSettings />);
    expect(container.textContent).toBe("");
  });
});
