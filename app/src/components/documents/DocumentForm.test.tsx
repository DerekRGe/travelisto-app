// @vitest-environment jsdom
/**
 * The add and edit form for a trip document (roadmap F.4, docs/evidence/F.2/form.md): one group per trip language, every refusal in
 * F.2's words where the design says it (under its field, or at the top of the sheet), the local checks before anything is sent, a
 * second file failing after the first, replacing a file, and Remove for owners only, asked first.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { resetDocuments } from "@/lib/documents";
import type { TripDocument } from "@/shared/trip-documents";
import { installFixtureSettings } from "@/test/trip-settings";

const who = vi.hoisted(() => ({ owner: false, connection: "online" as "online" | "offline" }));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/people", async (orig) => {
  const people = () => ({
    isFamily: false,
    isTraveler: true,
    readOnly: false,
    me: { id: "seed-blair", name: "Blair", admin: who.owner },
    myId: "seed-blair",
    roster: [
      { id: "seed-alex", name: "Alex" },
      { id: "seed-blair", name: "Blair" },
      { id: "seed-casey", name: "Casey" },
    ],
    personName: (id: string) => id,
    connection: who.connection,
  } satisfies PeopleData);
  return { ...(await orig<typeof import("@/lib/people")>()), usePeople: people, useOptionalPeople: people } satisfies PeopleMock;
});
vi.mock("@/lib/toast", () => ({
  toast: Object.assign((m: string) => void toasts.push(m), { success: (m: string) => void toasts.push(m), error: (m: string) => void toasts.push(m) }),
}));

const sw = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => name === "document-change-note" && sw.on }));

import { DocumentForm } from "./DocumentForm";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const MB = 1024 * 1024;
const pdf = (name: string, size?: number) => {
  const f = new File(["%PDF-1.7\n%made up\n"], name, { type: "application/pdf" });
  if (size) Object.defineProperty(f, "size", { value: size });
  return f;
};
const notPdf = (name: string) => new File(["PK\u0003\u0004 a zip"], name, { type: "application/pdf" });

const OLD = "2027-01-21T10:00:00.000Z";
const existing: TripDocument = {
  id: "d-pack",
  languages: [
    { lang: "en", title: "Packing list for the coast", file: { contentType: "application/pdf", size: 2.4 * MB, version: 1, updatedAt: "2027-01-27T10:00:00.000Z", url: "/x" } },
    { lang: "es-MX", title: "Lista de equipaje para la costa", file: null },
  ],
  audience: { kind: "travelers" },
  topic: null,
  position: 0,
  addedBy: "seed-blair",
  createdAt: OLD,
  updatedAt: OLD,
};

type Sent = { method: string; path: string; search: string; body: unknown };
let sent: Sent[] = [];
let answer: (s: Sent) => Response | Promise<Response>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  who.owner = false;
  who.connection = "online";
  sw.on = true;
  toasts.length = 0;
  sent = [];
  resetDocuments();
  installFixtureSettings({ languages: ["en", "es-MX"] });
  answer = (s) => json({ ...existing, id: "d-new", languages: [{ lang: s.path.endsWith("es-MX") ? "es-MX" : "en", title: "x", file: null }] }, 201);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url, "https://trip.example");
    const s = { method: init.method ?? "GET", path: u.pathname, search: u.search, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
    sent.push(s);
    return answer(s);
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.removeAttribute("open"); } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

function open(doc: TripDocument | null = null) {
  const onDone = vi.fn();
  render(<DocumentForm open doc={doc} onClose={() => {}} onDone={onDone} />);
  return onDone;
}
const group = (lang: "English" | "Spanish") => screen.getByRole("group", { name: `In ${lang}` });
const title = (lang: "English" | "Spanish") => within(group(lang)).getByLabelText("Title");
const fileInput = (lang: "English" | "Spanish") => group(lang).querySelector<HTMLInputElement>('input[type="file"]')!;
const choose = async (lang: "English" | "Spanish", f: File) => {
  fireEvent.change(fileInput(lang), { target: { files: [f] } });
  await waitFor(() => expect(group(lang)).toHaveTextContent(f.name));
};
const submit = () => fireEvent.click(screen.getByRole("button", { name: /^(Add document|Save)$/ }));

describe("stopping and signal (F.8)", () => {
  it("closing the sheet while a file uploads stops the request, sends nothing more and says nothing was added", async () => {
    let stoppedSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      sent.push({ method: init.method ?? "GET", path: new URL(url, "https://trip.example").pathname, search: "", body: init.body });
      stoppedSignal = init.signal ?? undefined;
      return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))));
    });
    const onDone = vi.fn();
    const { rerender } = render(<DocumentForm open doc={null} onClose={() => {}} onDone={onDone} />);
    fireEvent.change(title("English"), { target: { value: "Packing list" } });
    fireEvent.change(title("Spanish"), { target: { value: "Lista" } });
    await choose("English", pdf("a.pdf"));
    await choose("Spanish", pdf("b.pdf"));
    submit();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(screen.getByRole("button", { name: t.documents.form.uploadingPlain })).toHaveAttribute("aria-disabled", "true");
    rerender(<DocumentForm open={false} doc={null} onClose={() => {}} onDone={onDone} />);
    expect(stoppedSignal?.aborted).toBe(true);
    expect(toasts).toEqual([t.documents.form.stopped]);
    await new Promise((r) => setTimeout(r, 20));
    // The Spanish file is never sent, and the sheet is not told the document was added.
    expect(sent.map((x) => x.method)).toEqual(["POST"]);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("stopped while the second language's file uploads: says the document stands in the first language only", async () => {
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      sent.push({ method: init.method ?? "GET", path: new URL(url, "https://trip.example").pathname, search: "", body: init.body });
      if (init.method === "POST") return Promise.resolve(json({ ...existing, id: "d-new" }, 201));
      return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("stopped", "AbortError"))));
    });
    const onDone = vi.fn();
    const { rerender } = render(<DocumentForm open doc={null} onClose={() => {}} onDone={onDone} />);
    fireEvent.change(title("English"), { target: { value: "Packing list" } });
    fireEvent.change(title("Spanish"), { target: { value: "Lista" } });
    await choose("English", pdf("a.pdf"));
    await choose("Spanish", pdf("b.pdf"));
    submit();
    await waitFor(() => expect(sent.map((x) => x.method)).toEqual(["POST", "PUT"]));
    rerender(<DocumentForm open={false} doc={null} onClose={() => {}} onDone={onDone} />);
    expect(toasts).toEqual([t.documents.form.stoppedAddedIn("English")]);
  });

  it("says at once, not on Add, when the device has no signal", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    open();
    expect(screen.getByRole("alert")).toHaveTextContent(t.documents.problem.offline);
  });
});

describe("adding", () => {
  it("is cut by language, the reader's first; a one-language trip has no groups and the short intro", () => {
    open();
    expect(group("English").compareDocumentPosition(group("Spanish")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(t.documents.form.intro)).toBeInTheDocument();
    cleanup();
    installFixtureSettings({ languages: ["en"] });
    open();
    expect(screen.queryByRole("group", { name: "In English" })).toBeNull();
    expect(screen.getByText(t.documents.form.introOne)).toBeInTheDocument();
  });

  it("sends the first file with the document and the second to its language, then says Document added", async () => {
    const onDone = open();
    fireEvent.change(title("English"), { target: { value: "Packing list" } });
    fireEvent.change(title("Spanish"), { target: { value: "Lista de equipaje" } });
    await choose("English", pdf("packing-en.pdf"));
    await choose("Spanish", pdf("packing-es.pdf"));
    fireEvent.change(screen.getByLabelText(t.documents.form.topicLabel), { target: { value: "packing" } });
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("d-new"));
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(["POST /api/trip/documents", "PUT /api/trip/documents/d-new/files/es-MX"]);
    const q = new URLSearchParams(sent[0].search);
    expect([q.get("lang"), q.get("title.en"), q.get("title.es-MX"), q.get("topic"), q.getAll("for")]).toEqual(["en", "Packing list", "Lista de equipaje", "packing", []]);
    expect(toasts).toEqual([t.documents.form.added]);
  });

  it("a second file that fails leaves the document in one language, and the toast says so", async () => {
    answer = (s) => (s.method === "PUT" ? json({ error: "x" }, 500) : json({ ...existing, id: "d-new" }, 201));
    const onDone = open();
    fireEvent.change(title("English"), { target: { value: "Packing list" } });
    fireEvent.change(title("Spanish"), { target: { value: "Lista" } });
    await choose("English", pdf("a.pdf"));
    await choose("Spanish", pdf("b.pdf"));
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("d-new"));
    expect(toasts).toEqual([t.documents.form.partial("English", "Spanish")]);
  });

  it("only some travelers: the one adding first and ticked, the rest by name; nobody ticked is refused under the boxes", async () => {
    open();
    fireEvent.click(screen.getByLabelText(t.documents.form.whoSome));
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((b) => b.closest("label")?.textContent)).toEqual(["Blair (you)", "Alex", "Casey"]);
    expect(boxes[0]).toBeChecked();
    expect(screen.getByText(t.documents.form.whoSomeHelp)).toBeInTheDocument();
    fireEvent.click(boxes[0]);
    fireEvent.change(title("English"), { target: { value: "A" } });
    fireEvent.change(title("Spanish"), { target: { value: "B" } });
    await choose("English", pdf("a.pdf"));
    submit();
    expect(await screen.findAllByText(t.documents.problem.noPeople, { exact: false })).not.toHaveLength(0);
    expect(sent).toEqual([]);
    fireEvent.click(screen.getAllByRole("checkbox")[2]);
    submit();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(new URLSearchParams(sent[0].search).getAll("for")).toEqual(["seed-casey"]);
  });
});

describe("every refusal, in words, where it happened", () => {
  it("a file that is not a PDF by its first bytes, under that language's File; nothing is kept", async () => {
    open();
    fireEvent.change(fileInput("Spanish"), { target: { files: [notPdf("costa.pdf")] } });
    const said = await within(group("Spanish")).findByText(t.documents.problem.notPdf("costa.pdf"));
    expect(said).toHaveClass("problem");
    expect(fileInput("Spanish")).toHaveAttribute("aria-invalid", "true");
    expect(fileInput("Spanish")).toHaveAccessibleDescription(expect.stringContaining(t.documents.problem.notPdf("costa.pdf")));
    expect(within(group("English")).queryByText(/isn't a PDF/)).toBeNull();
  });

  it("a file of another type, and one over 15 MB, with its size", async () => {
    open();
    fireEvent.change(fileInput("English"), { target: { files: [new File(["hello"], "notes.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" })] } });
    expect(await within(group("English")).findByText(t.documents.problem.notPdf("notes.docx"))).toBeInTheDocument();
    fireEvent.change(fileInput("English"), { target: { files: [pdf("scan.pdf", 22.8 * MB)] } });
    expect(await within(group("English")).findByText(t.documents.problem.tooBig("scan.pdf", "22.8 MB"))).toBeInTheDocument();
  });

  it("a missing title in each language, no file at all: under each field, with a summary that takes focus; nothing is sent", async () => {
    open();
    submit();
    const summary = await screen.findByRole("group", { name: t.common.fixThese(3) });
    expect(document.activeElement).toBe(summary);
    expect(within(group("English")).getByText(t.documents.problem.titleMissing("English"))).toBeInTheDocument();
    expect(within(group("Spanish")).getByText(t.documents.problem.titleMissing("Spanish"))).toBeInTheDocument();
    expect(within(group("English")).getByText(t.documents.problem.noFile)).toBeInTheDocument();
    expect(title("Spanish")).toHaveAttribute("aria-invalid", "true");
    // A summary line jumps to its field.
    fireEvent.click(within(summary).getByRole("button", { name: new RegExp(t.documents.problem.titleMissing("Spanish")) }));
    expect(document.activeElement).toBe(title("Spanish"));
    expect(sent).toEqual([]);
  });

  it("on a one-language trip, the one-language words", async () => {
    installFixtureSettings({ languages: ["en"] });
    open();
    submit();
    expect(await screen.findAllByText(t.documents.problem.titleMissingOne)).not.toHaveLength(0);
    expect(screen.getAllByText(t.documents.problem.noFileOne)).not.toHaveLength(0);
  });

  it("a title over 80 characters: said live with the count, never cut (no maxLength); the count shows from 60", () => {
    open();
    const field = title("English");
    expect(field).not.toHaveAttribute("maxLength");
    fireEvent.change(field, { target: { value: "a".repeat(64) } });
    expect(screen.getByText(t.documents.form.titleCount(64))).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "a".repeat(93) } });
    expect(within(group("English")).getByText(t.documents.problem.titleLong(93))).toBeInTheDocument();
    expect(field).toHaveValue("a".repeat(93));
  });

  it.each([
    [429, "tooMany"],
    [503, "notSetUp"],
    [500, "failed"],
  ] as const)("the Worker answering %i: at the top of the sheet, what was chosen kept", async (status, key) => {
    answer = () => json({ error: "x" }, status);
    const onDone = open();
    fireEvent.change(title("English"), { target: { value: "A" } });
    fireEvent.change(title("Spanish"), { target: { value: "B" } });
    await choose("English", pdf("a.pdf"));
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem[key]);
    expect(title("English")).toHaveValue("A");
    expect(group("English")).toHaveTextContent("a.pdf");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("the Worker refusing the file as not a PDF: under that file, in the same words", async () => {
    answer = () => json({ error: "not a pdf", code: "not_pdf" }, 400);
    open();
    fireEvent.change(title("English"), { target: { value: "A" } });
    fireEvent.change(title("Spanish"), { target: { value: "B" } });
    await choose("English", pdf("sneaky.pdf"));
    submit();
    expect(await within(group("English")).findByText(t.documents.problem.notPdf("sneaky.pdf"))).toBeInTheDocument();
  });

  it("offline: said before anything is sent, with what was chosen kept", async () => {
    who.connection = "offline";
    open();
    fireEvent.change(title("English"), { target: { value: "A" } });
    fireEvent.change(title("Spanish"), { target: { value: "B" } });
    await choose("English", pdf("a.pdf"));
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem.offline);
    expect(sent).toEqual([]);
    expect(group("English")).toHaveTextContent("a.pdf");
  });

  it("someone else changed it meanwhile (409): at the top of the sheet", async () => {
    answer = () => json({ error: "moved" }, 409);
    open(existing);
    fireEvent.change(title("English"), { target: { value: "Packing list, new" } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem.changed);
  });
});

describe("editing", () => {
  it("shows each language's file: the current one with Replace, or none yet with Choose", () => {
    open(existing);
    expect(screen.getByRole("heading", { name: t.documents.form.titleEdit })).toBeInTheDocument();
    expect(group("English")).toHaveTextContent(t.documents.form.current("2.4 MB", "27 Jan"));
    expect(within(group("English")).getByLabelText(t.documents.form.replaceLabel("English"))).toBeInTheDocument();
    expect(group("Spanish")).toHaveTextContent(t.documents.form.noFileYet("Spanish"));
    expect(title("English")).toHaveValue("Packing list for the coast");
  });

  it("replacing a file: its name and size, the note said once before Save, then only that file is sent", async () => {
    answer = () => json(existing);
    const onDone = open(existing);
    await choose("English", pdf("packing-v2.pdf"));
    expect(screen.getByText(t.documents.form.replaceNote)).toBeInTheDocument();
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("d-pack"));
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(["PUT /api/trip/documents/d-pack/files/en"]);
    expect(toasts).toEqual([t.documents.form.saved]);
  });

  it("changing a title and who it is for is one change", async () => {
    answer = () => json(existing);
    const onDone = open(existing);
    fireEvent.change(title("Spanish"), { target: { value: "Lista para la costa" } });
    fireEvent.click(screen.getByLabelText(t.documents.form.whoSome));
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "PATCH", path: "/api/trip/documents/d-pack" });
    expect(sent[0].body).toEqual({ titles: { en: "Packing list for the coast", "es-MX": "Lista para la costa" }, audience: { kind: "named", ids: ["seed-blair"] } });
  });

  it("a traveler has no Remove", () => {
    open(existing);
    expect(screen.queryByRole("button", { name: t.documents.form.remove })).toBeNull();
  });

  it("an owner removes, asked first: Keep it goes back, Remove removes", async () => {
    who.owner = true;
    answer = () => json({ ok: true });
    const onDone = open(existing);
    fireEvent.click(screen.getByRole("button", { name: t.documents.form.remove }));
    expect(screen.getByText(t.documents.form.removeConfirm("Packing list for the coast"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t.documents.form.removeNo }));
    expect(screen.queryByText(t.documents.form.removeConfirm("Packing list for the coast"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t.documents.form.remove }));
    fireEvent.click(screen.getByRole("button", { name: t.documents.form.removeYes }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(null));
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual(["DELETE /api/trip/documents/d-pack"]);
    expect(toasts).toEqual([t.documents.form.removed]);
  });
});

describe("what changed (R.11)", () => {
  const field = () => screen.queryByLabelText(t.documents.form.noteLabel);
  const both: TripDocument = { ...existing, languages: existing.languages.map((l) => ({ ...l, file: existing.languages[0].file })) };

  it("is asked only while a file is being replaced: never when adding, for a title, or for a language's first file", async () => {
    open();
    await choose("English", pdf("a.pdf"));
    expect(field()).toBeNull();
    cleanup();
    open(existing);
    fireEvent.change(title("English"), { target: { value: "Another title" } });
    await choose("Spanish", pdf("first-es.pdf"));
    expect(field()).toBeNull();
    await choose("English", pdf("v2.pdf"));
    expect(field()).toHaveAttribute("maxlength", "140");
    expect(field()).toHaveAccessibleDescription(t.documents.form.noteHelp);
    fireEvent.click(screen.getByRole("button", { name: t.documents.form.keepCurrent }));
    expect(field()).toBeNull();
  });

  const calls = () => sent.map((x) => `${x.method} ${x.path.replace("/api/trip/documents/d-pack", "")}`);
  const addresses = () => sent.map((x) => decodeURIComponent(`${x.path}${x.search}`.replace(/\+/g, " "))).join();

  it("sends one line, tidied, once, after every file of the save, and in no address", async () => {
    answer = () => json(both);
    const onDone = open(both);
    await choose("English", pdf("v2.pdf"));
    await choose("Spanish", pdf("v2-es.pdf"));
    fireEvent.change(field()!, { target: { value: "  New <north>\tentrance  " } });
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls()).toEqual(["PUT /files/en", "PUT /files/es-MX", "PATCH "]);
    expect(sent[2].body).toEqual({ changeNote: "New <north> entrance" });
    expect(addresses()).not.toContain("entrance");
  });

  it("when only the line fails, says so, and Save again sends the line and not the file", async () => {
    let fail = true;
    answer = (x) => (x.method === "PATCH" && fail ? json({ error: "x" }, 500) : json(both));
    const onDone = open(both);
    await choose("English", pdf("v2.pdf"));
    fireEvent.change(field()!, { target: { value: "New gate" } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem.noteNotSaved);
    expect(onDone).not.toHaveBeenCalled();
    expect(field()).toHaveValue("New gate");
    fail = false;
    sent = [];
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls()).toEqual(["PATCH "]);
    expect(sent[0].body).toEqual({ changeNote: "New gate" });
  });

  // Both when the line follows its file and when it is sent alone afterwards. The file is stored, so never "this wasn't saved".
  it.each<["noteOffline" | "noteChanged" | "noteNotSaved", () => Response]>([
    ["noteOffline", () => { throw new TypeError("Failed to fetch"); }],
    ["noteChanged", () => json({ error: "x" }, 409)],
    ["noteNotSaved", () => json({ error: "x" }, 429)],
    ["noteNotSaved", () => json({ error: "x" }, 503)],
  ])("when only the line is refused, says why and that the file is saved, and keeps the line (%s)", async (problem, refuse) => {
    answer = (x) => (x.method === "PATCH" ? refuse() : json(both));
    const onDone = open(both);
    await choose("English", pdf("v2.pdf"));
    fireEvent.change(field()!, { target: { value: "New gate" } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem[problem]);
    expect(screen.getByRole("alert")).toHaveTextContent(/^The new file is saved, but .*what changed isn't\./);
    expect(calls()).toEqual(["PUT /files/en", "PATCH "]);
    sent = [];
    submit();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem[problem]);
    expect(calls()).toEqual(["PATCH "]);
    expect(field()).toHaveValue("New gate");
    expect(onDone).not.toHaveBeenCalled();
  });

  it.each<["tooMany" | "notSetUp", number]>([["tooMany", 429], ["notSetUp", 503]])("when the file itself is refused, never says it is saved, keeps it and sends no line (%s)", async (problem, status) => {
    answer = (x) => (x.method === "PUT" ? json({ error: "x" }, status) : json(both));
    open(both);
    await choose("English", pdf("v2.pdf"));
    fireEvent.change(field()!, { target: { value: "New gate" } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem[problem]);
    expect(group("English")).toHaveTextContent("v2.pdf");
    expect(calls()).toEqual(["PUT /files/en"]);
  });

  it("pressing Save with no signal and only the line left says the file is saved, and sends nothing", async () => {
    answer = (x) => (x.method === "PATCH" ? json({ error: "x" }, 500) : json(both));
    open(both);
    await choose("English", pdf("v2.pdf"));
    fireEvent.change(field()!, { target: { value: "New gate" } });
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.problem.noteNotSaved);
    who.connection = "offline";
    fireEvent.change(field()!, { target: { value: "New north gate" } });
    sent = [];
    submit();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(t.documents.problem.noteOffline));
    expect(sent).toEqual([]);
  });

  it("when the second file fails, Save again sends it alone, then the line", async () => {
    let fail = true;
    answer = (x) => (x.path.endsWith("es-MX") && fail ? json({ error: "x" }, 500) : json(both));
    const onDone = open(both);
    await choose("English", pdf("v2.pdf"));
    await choose("Spanish", pdf("v2-es.pdf"));
    fireEvent.change(field()!, { target: { value: "New gate" } });
    submit();
    await screen.findByRole("alert");
    fail = false;
    sent = [];
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls()).toEqual(["PUT /files/es-MX", "PATCH "]);
  });

  it("left empty, sends none; and with the switch off there is no field", async () => {
    answer = () => json(existing);
    const onDone = open(existing);
    await choose("English", pdf("v2.pdf"));
    fireEvent.change(field()!, { target: { value: "   " } });
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(calls()).toEqual(["PUT /files/en"]);
    cleanup();
    sw.on = false;
    open(existing);
    await choose("English", pdf("v2.pdf"));
    expect(field()).toBeNull();
  });
});
