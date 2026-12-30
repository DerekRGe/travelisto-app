// @vitest-environment jsdom
/**
 * The Documents page (roadmap F.4), each state F.2 drew (docs/evidence/F.2/documents-page.md → States): loading, failed, offline with and
 * without a list (and with and without a copy on this device, as far as the page says it), empty in each role's words, a title missing
 * in the reader's language, one language only, a document for named people, "New" since the last visit, who sees Edit, and Change order.
 * The list comes from the real data layer (lib/documents.ts) over a stubbed fetch.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t, useLang } from "@/i18n";
import { loadDocuments, markDocumentOpened, markDocumentsVisited, resetDocuments, resetDocumentsSeen } from "@/lib/documents";
import type { DocumentFile, DocumentLanguage, TripDocument } from "@/shared/trip-documents";
import { installFixtureSettings } from "@/test/trip-settings";

type Role = "owner" | "traveler" | "follower";
const who = vi.hoisted(() => ({ role: "traveler" as Role, id: "seed-blair", connection: "online" as "online" | "offline", readOnly: false }));
const device = vi.hoisted(() => ({ known: false, saved: new Set<string>() }));

function people() {
  const follower = who.role === "follower";
  const names: Record<string, string> = { "seed-alex": "Alex", "seed-blair": "Blair", "seed-casey": "Casey" };
  return {
    isFamily: follower,
    isTraveler: !follower,
    readOnly: follower || who.readOnly,
    canWrite: !follower && !who.readOnly,
    me: follower ? null : { id: who.id, name: names[who.id], admin: who.role === "owner" },
    myId: follower ? null : who.id,
    roster: Object.entries(names).map(([id, name]) => ({ id, name })),
    personName: (id: string | null | undefined, fallback = "") => (id ? (names[id] ?? fallback) : fallback),
    isMe: (id?: string | null) => id === who.id,
    connection: who.connection,
  } satisfies PeopleData;
}
vi.mock("@/lib/people", async (orig) => ({ ...(await orig<typeof import("@/lib/people")>()), usePeople: () => people(), useOptionalPeople: () => people() } satisfies PeopleMock));
vi.mock("@/lib/documents-saved", () => ({ useSavedDocuments: () => ({ known: device.known, has: (d: { id: string }) => device.saved.has(d.id) }) }));

const sw = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => name === "document-change-note" && sw.on }));

import DocumentsPage from "./DocumentsPage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

const file = (version: number, updatedAt: string, size = 2_400_000): DocumentFile => ({ contentType: "application/pdf", size, version, updatedAt, url: "/x" });
const lang = (l: DocumentLanguage["lang"], title: string, f: DocumentFile | null): DocumentLanguage => ({ lang: l, title, file: f });
const OLD = "2027-01-21T10:00:00.000Z";
function doc(id: string, languages: DocumentLanguage[], extra: Partial<TripDocument> = {}): TripDocument {
  return { id, languages, audience: { kind: "travelers" }, topic: null, position: 0, addedBy: "seed-alex", createdAt: OLD, updatedAt: OLD, ...extra };
}
const packing = doc("d-pack", [lang("en", "Packing list for the coast", file(1, OLD)), lang("es-MX", "Lista de equipaje para la costa", file(1, OLD))], { position: 0 });
const airport = doc("d-air", [lang("en", "Getting through Testport airport", null), lang("es-MX", "Cómo pasar por el aeropuerto de Testport", file(1, OLD, 1_100_000))], {
  position: 1,
  addedBy: "seed-blair",
});
const trail = doc("d-trail", [lang("en", "Sintra trail map", file(1, OLD, 380_000))], { position: 2 });
const car = doc("d-car", [lang("en", "Car hire: what to bring", file(1, OLD)), lang("es-MX", "Renta de auto", file(1, OLD))], {
  position: 3,
  audience: { kind: "named", ids: ["seed-blair", "seed-casey"] },
});
const ALL = [packing, airport, trail, car];

let answer: (method: string, path: string, body: unknown) => Promise<Response> | Response;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
let sent: { method: string; path: string; body: unknown }[] = [];

beforeEach(() => {
  who.role = "traveler";
  who.id = "seed-blair";
  who.connection = "online";
  who.readOnly = false;
  sw.on = true;
  device.known = false;
  device.saved = new Set();
  sent = [];
  localStorage.clear();
  resetDocuments();
  resetDocumentsSeen();
  installFixtureSettings({ languages: ["en", "es-MX"] });
  answer = () => json({ documents: ALL });
  // The made-up documents are from early 2027: read them a few days later.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-29T10:00:00.000Z"));
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const u = new URL(url, "https://trip.example");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    sent.push({ method: init.method ?? "GET", path: u.pathname, body });
    return answer(init.method ?? "GET", u.pathname, body);
  });
});
afterEach(() => {
  cleanup();
  renderHook(() => useLang()).result.current.setLang("en");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = () =>
  render(
    <MemoryRouter>
      <DocumentsPage />
    </MemoryRouter>,
  );
const rows = () => within(screen.getByRole("list", { name: t.documents.title })).getAllByRole("listitem");

describe("the list", () => {
  it("shows every document in the order set, each a link to the reader with its languages, size and when", async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    const [first, second, third] = rows();
    expect(within(first).getByRole("link", { name: "Packing list for the coast" })).toHaveAttribute("href", "/documents/d-pack");
    expect(first).toHaveTextContent("In English and Spanish");
    expect(first).toHaveTextContent("2.3 MB");
    expect(first).toHaveTextContent("Added 21 Jan");
    // One language only: said in words.
    expect(second).toHaveTextContent("Only in Spanish");
    expect(third).toHaveTextContent("Only in English");
    expect(third).toHaveTextContent("371 KB");
  });

  it("marks a title shown in the other language with its language, and says which when the reader's language has a file", async () => {
    renderHook(() => useLang()).result.current.setLang("es-MX");
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    // No Spanish title, no Spanish file: the English title, lang="en", and "Solo en inglés" says both.
    const trailTitle = within(rows()[2]).getByText("Sintra trail map");
    expect(trailTitle).toHaveAttribute("lang", "en");
    expect(rows()[2]).toHaveTextContent("Solo en inglés");
    expect(rows()[2]).not.toHaveTextContent("Título en inglés");
  });

  it("says 'Title in …' when the title is in the other language but the reader's language has a file", async () => {
    const late = doc("d-late", [lang("en", "Sintra trail map", file(1, OLD)), lang("es-MX", "", file(1, OLD))]);
    answer = () => json({ documents: [late] });
    renderHook(() => useLang()).result.current.setLang("es-MX");
    show();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("Título en inglés");
    expect(rows()[0]).toHaveTextContent("En inglés y español");
  });

  it("leaves the language part out on a one-language trip", async () => {
    installFixtureSettings({ languages: ["en"] });
    answer = () => json({ documents: [trail] });
    show();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).not.toHaveTextContent("Only in");
  });

  it("says who a document for named people is for: the names to an owner, 'you' to a named person", async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows()[3]).toHaveTextContent("For you and Casey");
    cleanup();
    who.role = "owner";
    who.id = "seed-alex";
    resetDocuments();
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(rows()[3]).toHaveTextContent("For Blair and Casey");
  });

  it("marks what is new or has a new version since the last visit", async () => {
    markDocumentsVisited("seed-blair", [doc("d-old", [lang("en", "Old", file(1, "2027-01-13T10:00:00.000Z"))], { createdAt: "2027-01-13T10:00:00.000Z" })]);
    resetDocumentsSeen();
    const fresh = doc("d-new", [lang("en", "Fresh", file(1, "2027-01-25T10:00:00.000Z"))], { createdAt: "2027-01-25T10:00:00.000Z", position: 0 });
    const replaced = doc("d-rep", [lang("en", "Replaced", file(2, "2027-01-25T10:00:00.000Z"))], { createdAt: "2027-01-03T10:00:00.000Z", position: 1 });
    answer = () => json({ documents: [fresh, replaced] });
    show();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(within(rows()[0]).getByRole("link", { name: "Fresh New" })).toBeInTheDocument();
    expect(within(rows()[1]).getByRole("link", { name: "Replaced New version" })).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent("Added 4d ago");
    expect(rows()[1]).toHaveTextContent("Updated 4d ago");
  });

  it("says what changed on the row while the new version is still to be opened, as text, and not once it has been (R.11)", async () => {
    const opened = doc("d-rep", [lang("en", "Replaced", file(2, "2027-01-25T10:00:00.000Z"))], { changeNote: "New <b>gate</b>" });
    const plain = doc("d-plain", [lang("en", "Plain", file(2, "2027-01-25T10:00:00.000Z"))], { position: 1 });
    markDocumentOpened("seed-blair", "d-rep", "en", OLD);
    markDocumentOpened("seed-blair", "d-plain", "en", OLD);
    answer = () => json({ documents: [opened, plain] });
    show();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]).toHaveTextContent("What changed: New <b>gate</b>");
    expect(within(rows()[0]).getByRole("link")).toHaveAccessibleDescription(/What changed/);
    expect(rows()[1]).not.toHaveTextContent("What changed");
    act(() => markDocumentOpened("seed-blair", "d-rep", "en", "2027-01-25T10:00:00.000Z"));
    expect(rows()[0]).not.toHaveTextContent("What changed");
  });

  it("says nothing of what changed while the switch is off", async () => {
    sw.on = false;
    markDocumentOpened("seed-blair", "d-rep", "en", OLD);
    answer = () => json({ documents: [doc("d-rep", [lang("en", "Replaced", file(2, "2027-01-25T10:00:00.000Z"))], { changeNote: "New gate" })] });
    show();
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]).toHaveTextContent("New version");
    expect(rows()[0]).not.toHaveTextContent("New gate");
  });

  it("a list left open is asked again when the app comes back to the front after five minutes, and the replaced file is marked", async () => {
    markDocumentOpened("seed-blair", trail.id, "en", OLD);
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.queryByText("New version")).toBeNull();
    const asked = () => sent.filter((s) => s.method === "GET" && s.path === "/api/trip/documents").length;
    expect(asked()).toBe(1);
    // Back in front a minute later: the list is still fresh, nothing is asked.
    vi.setSystemTime(new Date("2027-01-29T10:01:00.000Z"));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(asked()).toBe(1);
    // Back in front after it went stale, and a file was replaced meanwhile.
    const replaced = { ...trail, languages: [lang("en", "Sintra trail map", file(2, "2027-01-29T10:03:00.000Z", 380_000))] };
    answer = () => json({ documents: [packing, airport, replaced, car] });
    vi.setSystemTime(new Date("2027-01-29T10:06:00.000Z"));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(asked()).toBe(2);
    expect(await screen.findByRole("link", { name: "Sintra trail map New version" })).toBeInTheDocument();
    expect(screen.getByText("New version")).toHaveAttribute("data-news", "newVersion");
  });

  it("offers Add, Edit and Change order to an owner only: a traveler reads, even a document they added (decided 2026-12-09)", async () => {
    // Blair added the airport document when travelers still could.
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.queryByRole("button", { name: /Edit|Add a document|Change order/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    who.role = "owner";
    who.id = "seed-alex";
    resetDocuments();
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Add a document" })).toBeEnabled();
  });

  it("offers nothing to change on a read-only trip", async () => {
    who.role = "owner";
    who.id = "seed-alex";
    who.readOnly = true;
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.queryByRole("button", { name: /Edit|Add a document|Change order/ })).toBeNull();
  });
});

describe("the states", () => {
  it("loading: the title, the lede and Add at once, skeleton rows, never an empty state", () => {
    who.role = "owner";
    who.id = "seed-alex";
    answer = () => new Promise(() => {});
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Documents" })).toBeInTheDocument();
    expect(screen.getByText(t.documents.lede)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a document" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(t.documents.loading);
    expect(screen.queryByText(t.empty.documents.traveler.title)).toBeNull();
  });

  it("failed: says so with Retry, which asks again; Add stays", async () => {
    who.role = "owner";
    who.id = "seed-alex";
    answer = () => json({ error: "boom" }, 500);
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.failed);
    expect(screen.getByRole("button", { name: "Add a document" })).toBeEnabled();
    answer = () => json({ documents: ALL });
    fireEvent.click(screen.getByRole("button", { name: t.shell.retry }));
    await waitFor(() => expect(rows()).toHaveLength(4));
  });

  it("offline with nothing saved: says the list is not on this device, with no Retry", async () => {
    who.role = "owner";
    who.id = "seed-alex";
    answer = () => Promise.reject(new TypeError("offline"));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.offlineNone);
    expect(screen.queryByRole("button", { name: t.shell.retry })).toBeNull();
    expect(screen.getByRole("button", { name: "Add a document" })).toBeDisabled();
  });

  it("offline with the list saved: the list, Add disabled with why, no Edit; nothing said about the device while it is not known", async () => {
    who.role = "owner";
    who.id = "seed-alex";
    await act(() => loadDocuments("seed-alex"));
    answer = () => Promise.reject(new TypeError("offline"));
    await act(() => loadDocuments("seed-alex", { force: true }));
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    const add = screen.getByRole("button", { name: "Add a document" });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription(t.documents.offlineAdd);
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.queryByText(t.documents.offlineSome)).toBeNull();
    expect(screen.queryByText(t.documents.row.notSaved)).toBeNull();
  });

  it("the device losing signal after the list loaded: Add says why at once, and no Edit (F.8)", async () => {
    who.role = "owner";
    who.id = "seed-alex";
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    act(() => void window.dispatchEvent(new Event("offline")));
    const add = screen.getByRole("button", { name: "Add a document" });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription(t.documents.offlineAdd);
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("offline with some saved on this device: the notice, and 'Not on this device yet' on the others only", async () => {
    device.known = true;
    device.saved = new Set(["d-pack", "d-car"]);
    who.connection = "offline";
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getByText(t.documents.offlineSome)).toBeInTheDocument();
    expect(rows().map((r) => r.textContent?.includes(t.documents.row.notSaved))).toEqual([false, true, true, false]);
  });

  it("empty, for an owner and for a traveler: each one's words, and the one step for the owner only", async () => {
    answer = () => json({ documents: [] });
    for (const role of ["owner", "traveler"] as const) {
      who.role = role;
      resetDocuments();
      show();
      expect(await screen.findByText(t.empty.documents[role].body!)).toBeInTheDocument();
      // The step is the only Add on the page, and only an owner has it.
      expect(screen.queryAllByRole("button", { name: /Add a document/ })).toHaveLength(role === "owner" ? 1 : 0);
      cleanup();
    }
  });

  it("empty and offline: the empty state with no step", async () => {
    answer = () => json({ documents: [] });
    who.connection = "offline";
    show();
    expect(await screen.findByText(t.empty.documents.traveler.title)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add a document/ })).toBeNull();
  });

  it("a follower is never asked for the list: the follower's words, no step", () => {
    who.role = "follower";
    show();
    expect(screen.getByText(t.empty.documents.follower.title)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe("Change order (owners)", () => {
  beforeEach(() => {
    who.role = "owner";
    who.id = "seed-alex";
  });

  it("is not offered to a traveler", async () => {
    who.role = "traveler";
    who.id = "seed-blair";
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.queryByRole("button", { name: t.documents.order })).toBeNull();
  });

  it("moves rows with ↑ and ↓, keeps focus on the moved row's button, and applies the order with Save order", async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    fireEvent.click(screen.getByRole("button", { name: t.documents.order }));
    expect(screen.getByText(t.documents.orderHelp)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
    expect(screen.getByRole("button", { name: t.documents.moveUp(packing.languages[0].title) })).toBeDisabled();
    const down = screen.getByRole("button", { name: t.documents.moveDown(packing.languages[0].title) });
    fireEvent.click(down);
    expect(rows()[1]).toHaveTextContent(packing.languages[0].title);
    await waitFor(() => expect(document.activeElement).toHaveAttribute("aria-label", t.documents.moveDown(packing.languages[0].title)));
    answer = (method, path, body) => (method === "PUT" && path.endsWith("/order") ? json(body) : json({ documents: ALL }));
    fireEvent.click(screen.getByRole("button", { name: t.documents.orderSave }));
    await waitFor(() => expect(screen.queryByText(t.documents.orderHelp)).toBeNull());
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "/api/trip/documents/order", body: { ids: ["d-air", "d-pack", "d-trail", "d-car"] } });
    expect(rows()[0]).toHaveTextContent(airport.languages[0].title);
  });

  it("a failed save keeps the new order on screen and says so; Cancel puts it back", async () => {
    show();
    await waitFor(() => expect(rows()).toHaveLength(4));
    fireEvent.click(screen.getByRole("button", { name: t.documents.order }));
    fireEvent.click(screen.getByRole("button", { name: t.documents.moveDown(packing.languages[0].title) }));
    answer = () => json({ error: "nope" }, 500);
    fireEvent.click(screen.getByRole("button", { name: t.documents.orderSave }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t.documents.orderFailed);
    expect(rows()[1]).toHaveTextContent(packing.languages[0].title);
    fireEvent.click(screen.getByRole("button", { name: t.documents.orderCancel }));
    expect(rows()[0]).toHaveTextContent(packing.languages[0].title);
  });
});
