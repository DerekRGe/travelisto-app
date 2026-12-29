// @vitest-environment jsdom
/** Feedback in the portal (roadmap U.7): the account menu's entry, the help page's, and the shortcut open the one form; the page is named by its route pattern. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router";
import type { PortalTrips } from "@/shared/portal";
import { portalApi } from "./api";
import { PortalData, portalRoutes } from "./PortalApp";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
beforeEach(() => {
  document.documentElement.lang = "en";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const signedIn = async (): Promise<PortalTrips> => ({ email: "me@example.com", trips: [], grants: [{ grant: "platform.admin", max_trips: null } as never] });
const signedOut = async (): Promise<PortalTrips> => {
  throw new Error("401");
};

function show(path: string, load = signedIn) {
  const router = createMemoryRouter(portalRoutes, { initialEntries: [path] });
  return render(
    <PortalData load={load}>
      <RouterProvider router={router} />
    </PortalData>,
  );
}
const sent = () => screen.getByTestId("feedback-sent");

describe("Send feedback in the portal", () => {
  it("the account menu's entry opens the form with this page's route pattern and name, in the portal area", async () => {
    show("/");
    fireEvent.click(await screen.findByRole("button", { name: /Account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    expect(await screen.findByRole("heading", { name: "Report a problem or suggest an improvement" })).toBeInTheDocument();
    expect(sent()).toHaveTextContent("Travelisto");
    expect(sent()).toHaveTextContent("Your trips");
    expect(sent()).toHaveTextContent("Not on a trip");
  });

  it("on an admin page the area is Admin; the same account menu is the entry", async () => {
    show("/admin");
    fireEvent.click(await screen.findByRole("button", { name: /Account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    await screen.findByTestId("feedback-sent");
    expect(sent()).toHaveTextContent("Admin");
    expect(sent()).toHaveTextContent("/admin");
  });

  it("the help page's button opens the general form (no page attached); the shortcut opens it with the page", async () => {
    show("/help");
    fireEvent.click(await screen.findByRole("button", { name: "Send feedback" }));
    await screen.findByTestId("feedback-sent");
    expect(screen.getByRole("checkbox", { name: "Include the page I'm on" })).not.toBeChecked();
    expect(sent()).not.toHaveTextContent("/help");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("feedback-sent")).toBeNull());
    fireEvent.keyDown(window, { key: "Ï", code: "KeyF", altKey: true, shiftKey: true });
    await screen.findByTestId("feedback-sent");
    expect(screen.getByRole("checkbox", { name: "Include the page I'm on" })).toBeChecked();
    expect(sent()).toHaveTextContent("/help");
  });

  it("signed out there is no form: the help page says to sign in, and the shortcut does nothing", async () => {
    show("/help", signedOut);
    expect(await screen.findByText(/Sign in to send feedback/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send feedback" })).toBeNull();
    fireEvent.keyDown(window, { code: "KeyF", altKey: true, shiftKey: true });
    expect(screen.queryByTestId("feedback-sent")).toBeNull();
  });

  it("sends through the portal's API and thanks the person", async () => {
    const calls: { url: string; body: { kind: string; context: { area: string } } }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "content-type": "application/json" } });
    });
    show("/");
    fireEvent.click(await screen.findByRole("button", { name: /Account/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
    fireEvent.change(await screen.findByLabelText("What happened?"), { target: { value: "Words" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/We got it/)).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/feedback");
    expect(calls[0].body).toMatchObject({ kind: "problem", context: { area: "portal" } });
  });

  describe("a send that outlives its opening (roadmap Q.8)", () => {
    /** Send, close while it is in flight, open again (the shortcut) and write another report; the first send then ends as the test says. */
    async function reopenedWhileSending() {
      let settle!: { resolve: (v: { received: true }) => void; reject: (e: unknown) => void };
      const first = new Promise<{ received: true }>((resolve, reject) => {
        settle = { resolve, reject };
      });
      const bodies: { id: string; text: string }[] = [];
      let n = 0;
      vi.spyOn(portalApi, "sendFeedback").mockImplementation((body) => {
        bodies.push({ id: body.id, text: body.text });
        return n++ === 0 ? first : Promise.resolve({ received: true });
      });
      show("/");
      fireEvent.click(await screen.findByRole("button", { name: /Account/ }));
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
      fireEvent.change(await screen.findByLabelText("What happened?"), { target: { value: "first report" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(bodies).toHaveLength(1));
      fireEvent.click(screen.getByRole("button", { name: "Close" })); // the form closes while the send is out
      await waitFor(() => expect(screen.queryByTestId("feedback-sent")).toBeNull());
      fireEvent.keyDown(window, { code: "KeyF", altKey: true, shiftKey: true });
      fireEvent.change(await screen.findByLabelText("What happened?"), { target: { value: "second report" } });
      return { bodies, first: settle };
    }

    it("the first send succeeding does not replace the new form with its thank-you", async () => {
      const { bodies, first } = await reopenedWhileSending();
      await act(async () => first.resolve({ received: true }));
      expect(screen.queryByText(/We got it/)).toBeNull();
      expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
      fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "second report, edited" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByText(/We got it/)).toBeInTheDocument();
      expect(bodies[1].text).toBe("second report, edited");
      expect(bodies[1].id).not.toBe(bodies[0].id);
    });

    it("the first send failing does not put its error in the new form", async () => {
      const { first } = await reopenedWhileSending();
      await act(async () => first.reject(new Error("network down")));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
      expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    });
  });
});
