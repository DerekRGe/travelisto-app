// @vitest-environment jsdom
/**
 * The new-trip form keeps its answers and its step for the tab (design review, portal F1): a language switch or a reload mounts the form
 * again, and it opens where the person was. A trip made, or "Start again", clears them. Files are never kept: the form says to add them again.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newtrip as nt } from "@/i18n/en/newtrip";

const made = { id: "t1", name: "Test", url: "https://example.test", status: "live", invited: [], notInvited: [] };
vi.mock("./api", () => ({ ApiError: class extends Error {}, portalApi: { addressCheck: async () => ({ status: "free" }), createTrip: async () => made, addFile: async () => ({}) } }));
import { SetupForm } from "./SetupForm";

const setup = { looks: [], parent: "example.test", rateCurrencies: null } as never;
const mount = (onCreated: () => void = () => {}) => render(<SetupForm setup={setup} looksFailed={false} onCreated={onCreated} />);
const KEY = "travelisto.new-trip-draft.v1";
const heading = () => document.querySelector("form h2")?.firstChild?.textContent;

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

describe("the new-trip form keeps its answers for the tab", () => {
  it("answers and the step come back when the form is mounted again", () => {
    const first = mount();
    fireEvent.change(screen.getByLabelText(nt.name), { target: { value: "Coast trip" } });
    fireEvent.change(screen.getByLabelText(nt.country), { target: { value: "Portugal" } });
    fireEvent.click(screen.getByRole("button", { name: nt.next }));
    expect(heading()).toBe(nt.steps.when);
    first.unmount();

    mount();
    expect(heading()).toBe(nt.steps.when);
    fireEvent.click(screen.getByRole("button", { name: nt.previous }));
    expect((screen.getByLabelText(nt.name) as HTMLInputElement).value).toBe("Coast trip");
    expect((screen.getByLabelText(nt.country) as HTMLInputElement).value).toBe("Portugal");
    expect(screen.getByText(nt.keptLine, { exact: false })).toBeTruthy();
  });

  it("an empty form stores nothing, and a damaged draft is ignored", () => {
    mount();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    cleanup();
    sessionStorage.setItem(KEY, "{not json");
    mount();
    expect((screen.getByLabelText(nt.name) as HTMLInputElement).value).toBe("");
  });

  it("Start again clears the answers and the stored draft", () => {
    mount();
    fireEvent.change(screen.getByLabelText(nt.name), { target: { value: "Coast trip" } });
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: nt.startAgain }));
    expect((screen.getByLabelText(nt.name) as HTMLInputElement).value).toBe("");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("a trip made clears the draft", async () => {
    const onCreated = vi.fn();
    sessionStorage.setItem(KEY, JSON.stringify({ s: { name: "Coast trip", country: "Portugal", start: "2027-05-01", end: "2027-05-05", address: "coast-trip" }, step: "review", hadFiles: false }));
    mount(onCreated);
    fireEvent.click(screen.getByRole("button", { name: nt.create }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});
