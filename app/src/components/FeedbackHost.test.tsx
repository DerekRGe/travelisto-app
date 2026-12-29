// @vitest-environment jsdom
/**
 * The trip's feedback host (roadmap Q.8): a report sent from a trip and still in flight when the form is closed and opened again must not
 * touch the new form, whether the earlier send ends well or badly. The same through the portal's host is in portal/PortalFeedback.test.tsx;
 * the form itself is in FeedbackDialog.test.tsx.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FeedbackBody } from "@/shared/feedback";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const sends: { body: FeedbackBody; settle: { resolve: (v: { queued: boolean }) => void; reject: (e: unknown) => void } }[] = [];
// The write queue and the people provider are stood in for: the host's own behaviour is under test, not the queue's.
vi.mock("@/lib/feedback-write", () => ({ feedbackWrite: { kind: "feedback.send" }, sendFeedbackDirect: async () => ({ received: true }) }));
vi.mock("@/lib/people", () => ({
  usePeople: () => ({
    isFamily: false,
    viewer: { name: "Sam", role: "traveler", admin: undefined },
    canWrite: true,
    write: (_def: unknown, a: { body: FeedbackBody }) =>
      new Promise<{ queued: boolean }>((resolve, reject) => {
        sends.push({ body: a.body, settle: { resolve, reject } });
      }),
  } satisfies PeopleData),
} satisfies PeopleMock));

const { FeedbackProvider, useFeedback } = await import("./FeedbackHost");

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterEach(() => {
  cleanup();
  sends.length = 0;
});

function Opener() {
  const open = useFeedback();
  return (
    <button type="button" onClick={() => open?.(true)}>
      open the form
    </button>
  );
}

async function reopenedWhileSending() {
  render(
    <MemoryRouter>
      <FeedbackProvider>
        <Opener />
      </FeedbackProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: "open the form" }));
  fireEvent.change(await screen.findByLabelText("What happened?"), { target: { value: "first report" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(sends).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Close" })); // closed while the send is out
  await waitFor(() => expect(screen.queryByLabelText("What happened?")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "open the form" }));
  fireEvent.change(await screen.findByLabelText("What happened?"), { target: { value: "second report" } });
}

describe("a send from a trip that outlives its opening", () => {
  it("succeeding later does not replace the new form with its thank-you", async () => {
    await reopenedWhileSending();
    await act(async () => sends[0].settle.resolve({ queued: false }));
    expect(screen.queryByText(/We got it/)).toBeNull();
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "second report, edited" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sends).toHaveLength(2));
    expect(sends[1].body.text).toBe("second report, edited");
    expect(sends[1].body.id).not.toBe(sends[0].body.id);
    await act(async () => sends[1].settle.resolve({ queued: true }));
    expect(await screen.findByText(/Saved on this phone/)).toBeInTheDocument(); // the second report's own result
  });

  it("failing later does not put its error in the new form", async () => {
    await reopenedWhileSending();
    await act(async () => sends[0].settle.reject(new Error("network down")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });
});
