// @vitest-environment jsdom
/** The feedback form (roadmap U.7): it lists what will be sent, sends exactly that, asks for words first, and explains a refusal beside the form. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { feedback as words } from "@/i18n/en/feedback";
import { feedback as palabras } from "@/i18n/es-MX/feedback";
import type { Where } from "@/lib/feedback-context";
import type { FeedbackBody } from "@/shared/feedback";
import { FeedbackDialog, FeedbackError, type FeedbackSend } from "./FeedbackDialog";

// jsdom has no <dialog> methods.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
afterEach(cleanup);

const where: Where = { area: "trip", route: "/hotels", page: "Hotels", item: "lx-casa-rio", role: "owner", lang: "en" };

function show(send: FeedbackSend = async () => "sent", over: { attachPage?: boolean; w?: typeof words; where?: Where } = {}) {
  const onClose = vi.fn();
  render(<FeedbackDialog words={over.w ?? words} open onClose={onClose} where={over.where ?? where} attachPage={over.attachPage ?? true} send={send} />);
  return { onClose };
}
const sentList = () => within(screen.getByTestId("feedback-sent"));

describe("FeedbackDialog", () => {
  it("shows what will be sent: the page, the route pattern, the open item, and the facts about the device; no email, no name", () => {
    show();
    for (const label of ["Area", "Page address", "Page", "Open item", "App version", "Language", "Your role here", "Device", "Browser", "Screen width", "Connection", "Time"]) expect(sentList().getAllByText(label).length).toBeGreaterThan(0);
    expect(sentList().getByText("/hotels")).toBeInTheDocument();
    expect(sentList().getByText("Hotels")).toBeInTheDocument();
    expect(sentList().getByText("lx-casa-rio")).toBeInTheDocument();
    expect(sentList().getByText("Owner")).toBeInTheDocument();
    expect(screen.getByTestId("feedback-sent").textContent).not.toMatch(/@/);
  });

  it("sends exactly the listed context with the words, and says thank you", async () => {
    const send = vi.fn<FeedbackSend>(async () => "sent");
    show(send);
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "  The sheet will not scroll  " } });
    fireEvent.change(screen.getByLabelText(/What did you expect instead/), { target: { value: "It scrolls" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("We got it. It goes to the people who look after the app.");
    const body = send.mock.calls[0][0];
    expect(body).toMatchObject({ kind: "problem", text: "The sheet will not scroll", expected: "It scrolls", context: { area: "trip", route: "/hotels", page: "Hotels", item: "lx-casa-rio", role: "owner", lang: "en" } });
    expect(body.id).toMatch(/^fb-/);
    expect(JSON.stringify(body)).not.toMatch(/@/);
  });

  it("leaving the page off removes the page, address and item from the list and from what is sent (the general option)", async () => {
    const send = vi.fn<FeedbackSend>(async () => "sent");
    show(send);
    fireEvent.click(screen.getByRole("checkbox", { name: "Include the page I'm on" }));
    expect(sentList().queryByText("Page address")).toBeNull();
    expect(sentList().queryByText("Open item")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "An idea for the app" }));
    expect(screen.queryByLabelText(/What did you expect/)).toBeNull(); // only a problem asks what was expected
    fireEvent.change(screen.getByLabelText("What would you like?"), { target: { value: "Dark maps" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    const { context, kind } = send.mock.calls[0][0];
    expect(kind).toBe("idea");
    expect(context).not.toHaveProperty("route");
    expect(context).not.toHaveProperty("page");
    expect(context).not.toHaveProperty("item");
    expect(context.area).toBe("trip");
  });

  it("starts with the page off when opened for the general option, and offers no choice where there is no page", () => {
    show(async () => "sent", { attachPage: false });
    expect(screen.getByRole("checkbox", { name: "Include the page I'm on" })).not.toBeChecked();
    expect(sentList().queryByText("Page address")).toBeNull();
    cleanup();
    show(async () => "sent", { where: { area: "portal", role: "none", lang: "en" } });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("asks for words before sending: the error sits by the field and the form stays", async () => {
    const send = vi.fn<FeedbackSend>(async () => "sent");
    show(send);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const field = screen.getByLabelText("What happened?");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Write a few words about it, then send.");
    expect(field.getAttribute("aria-describedby")).toContain(screen.getByRole("alert").id);
    expect(send).not.toHaveBeenCalled();
  });

  it("explains a refusal and keeps what was written; a send kept on the phone says so", async () => {
    let next: "limit" | "offline" | "failed" | "queued" = "limit";
    const send: FeedbackSend = async () => {
      if (next === "queued") return "queued";
      throw new FeedbackError(next);
    };
    show(send);
    fireEvent.change(screen.getByLabelText("What happened?"), { target: { value: "Words" } });
    for (const [reason, text] of [["limit", words.limit], ["offline", words.offline], ["failed", words.failed]] as const) {
      next = reason;
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.getByLabelText("What happened?")).toHaveValue("Words");
    }
    next = "queued";
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(words.keptBody)).toBeInTheDocument();
  });

  it("reads in Spanish from the Spanish catalogue", () => {
    show(async () => "sent", { w: palabras, where: { ...where, lang: "es-MX" } });
    expect(screen.getByRole("heading", { name: "Reporta un problema o sugiere una mejora" })).toBeInTheDocument();
    expect(sentList().getByText("Español (México)")).toBeInTheDocument();
    expect(sentList().getByText("Organizador")).toBeInTheDocument();
  });
});

/** A promise settled by the test: the send "in flight" while the form is closed and opened again. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("a send that outlives its opening (roadmap Q.8)", () => {
  /** A form whose sends wait for the test, and a way to close it and open it again (a new opening: new report id, empty fields). */
  function setup() {
    const sends: { body: FeedbackBody; done: ReturnType<typeof deferred<"sent" | "queued">> }[] = [];
    const send: FeedbackSend = (body) => {
      const done = deferred<"sent" | "queued">();
      sends.push({ body, done });
      return done.promise;
    };
    const ui = (open: boolean) => <FeedbackDialog words={words} open={open} onClose={() => {}} where={where} attachPage send={send} />;
    const view = render(ui(true));
    const reopen = () => {
      view.rerender(ui(false));
      view.rerender(ui(true));
    };
    return { sends, reopen };
  }
  const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("an earlier send that succeeds after the form was reopened leaves the new form, its words and its editing as they are", async () => {
    const { sends, reopen } = setup();
    type("What happened?", "first report");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("button", { name: words.sending })).toBeDisabled();
    reopen();
    type("What happened?", "second report");
    await act(async () => sends[0].done.resolve("sent"));
    expect(screen.queryByText(words.sentBody)).toBeNull();
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    type("What happened?", "second report, edited"); // still a live form
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report, edited");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sends).toHaveLength(2);
    expect(sends[1].body).toMatchObject({ text: "second report, edited" });
    expect(sends[1].body.id).not.toBe(sends[0].body.id);
    await act(async () => sends[1].done.resolve("sent"));
    expect(await screen.findByText(words.sentBody)).toBeInTheDocument();
  });

  it("an earlier send that fails after the form was reopened shows no error in the new form", async () => {
    const { sends, reopen } = setup();
    type("What happened?", "first report");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    reopen();
    type("What happened?", "second report");
    await act(async () => sends[0].done.reject(new FeedbackError("failed")));
    expect(screen.queryByText(words.failed)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("an earlier send that ends while the new form is itself sending changes nothing: the new send still decides", async () => {
    const { sends, reopen } = setup();
    type("What happened?", "first report");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    reopen();
    type("What happened?", "second report");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => sends[0].done.resolve("sent"));
    expect(screen.queryByText(words.sentBody)).toBeNull();
    expect(screen.getByRole("button", { name: words.sending })).toBeDisabled();
    await act(async () => sends[1].done.reject(new FeedbackError("limit")));
    expect(screen.getByText(words.limit)).toBeInTheDocument(); // its own failure, kept with its own words
    expect(screen.getByLabelText("What happened?")).toHaveValue("second report");
  });

  it("closing while sending does not withdraw the report, and nothing on the form says it does", async () => {
    const { sends, reopen } = setup();
    type("What happened?", "first report");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    reopen();
    expect(sends).toHaveLength(1); // the send was made once and is not called again or aborted
    for (const w of [words.cancel, words.close, words.sending, words.send, words.sentBody, words.keptBody]) expect(w).not.toMatch(/withdraw|undo|unsend|retract|not sent/i);
    await act(async () => sends[0].done.resolve("sent"));
  });
});
