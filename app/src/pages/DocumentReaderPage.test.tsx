// @vitest-environment jsdom
/**
 * The document reader's states (roadmap F.5; docs/evidence/F.2/reader.md → States): opening, failed, one language only, a title not in
 * the reader's language, a newer version while open, not available; and with no signal (F.6): a saved copy, none, and the other
 * language's file saved when this one is not. The drawing itself (PDF.js) is the browser journey's
 * (e2e/documents-reader.spec.ts): here the pages are a stand-in that says it drew five.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/i18n";
import type { DocumentFileResult } from "@/lib/document-file";
import { resetDocumentsSeen, type DocumentsState } from "@/lib/documents";
import type { DocumentLanguage, TripDocument } from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";
import { installFixtureSettings } from "@/test/trip-settings";

const s = vi.hoisted(() => ({
  list: { documents: null, status: "loading" } as DocumentsState,
  listListeners: new Set<() => void>(),
  reload: vi.fn<() => Promise<void>>(),
  fetch: vi.fn<(url: string) => Promise<DocumentFileResult>>(),
  opened: vi.fn(),
  /** The files kept on this device (offline-documents.ts). */
  saved: null as Set<string> | null,
}));

vi.mock("@/lib/people", () => ({
  usePeople: () => ({ myId: "acc-1", isTraveler: true, isFamily: false, me: { id: "acc-1", admin: false } } satisfies PeopleData),
  useOptionalPeople: () => ({ myId: "acc-1", isTraveler: true, isFamily: false } satisfies PeopleData),
} satisfies PeopleMock));
vi.mock("@/lib/nav-phase", () => ({ useNavMode: () => "planning" }));
vi.mock("@/lib/document-file", () => ({ fetchDocumentFile: (url: string) => s.fetch(url) }));
vi.mock("@/lib/offline-documents", () => ({ savedDocumentUrls: () => s.saved, subscribeSavedDocuments: () => () => {} }));
vi.mock("@/lib/documents", async (real) => ({
  ...(await real<typeof import("@/lib/documents")>()),
  useDocuments: () => ({ ...useSyncExternalStore(subscribeList, () => s.list), reload: s.reload }),
  markDocumentOpened: (...a: unknown[]) => s.opened(...a),
}));
vi.mock("@/components/documents/DocumentPages", async () => {
  const { useEffect } = await import("react");
  return {
    PageSkeletons: () => <div data-testid="skeletons" />,
    DocumentPages: ({ onPages, onShown }: { onPages(n: number): void; onShown(): void }) => {
      useEffect(() => {
        onPages(5);
        onShown();
      }, []);
      return <div data-testid="pages" />;
    },
  };
});

const sw = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/switches", () => ({ useSwitch: (name: string) => name === "document-change-note" && sw.on }));

import DocumentReaderPage from "./DocumentReaderPage";
import type { PeopleData, PeopleMock } from "@/test/typed-mocks";

installFixtureSettings({ languages: ["en", "es-MX"] });

const file = (lang: string, version: number) => ({ contentType: "application/pdf" as const, size: 2000, version, updatedAt: "2027-01-03T10:00:00.000Z", url: `/api/trip/documents/d1/files/${lang}/v/${version}` });
const lang = (l: DocumentLanguage["lang"], title: string, version: number | null): DocumentLanguage => ({ lang: l, title, file: version ? file(l, version) : null });
const doc = (languages: DocumentLanguage[]): TripDocument => ({ id: "d1", languages, audience: { kind: "travelers" }, topic: null, position: 0, addedBy: "acc-2", createdAt: "2027-01-03T10:00:00.000Z", updatedAt: "2027-01-03T10:00:00.000Z" });
const both = (enVersion = 1) => doc([lang("en", "Sample guide", enVersion), lang("es-MX", "Guía de ejemplo", 1)]);
const pdf = (): DocumentFileResult => ({ ok: true, bytes: new TextEncoder().encode("%PDF-1.4").buffer as ArrayBuffer });

function subscribeList(listener: () => void) {
  s.listListeners.add(listener);
  return () => { s.listListeners.delete(listener); };
}
function setList(list: DocumentsState) {
  s.list = list;
  for (const listener of s.listListeners) listener();
}
const ready = (documents: TripDocument[]) => setList({ documents, status: "ready" });
const view = () =>
  render(
    <MemoryRouter initialEntries={["/documents/d1"]}>
      <Routes>
        <Route path="/documents/:id" element={<DocumentReaderPage />} />
        <Route path="/documents" element={<p>the list</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  s.fetch.mockReset();
  s.reload.mockReset().mockResolvedValue(undefined);
  s.opened.mockReset();
  s.saved = null;
  sw.on = true;
  s.list = { documents: null, status: "loading" };
  localStorage.clear();
  resetDocumentsSeen();
});
afterEach(cleanup);

describe("the document reader", () => {
  it("opening: page-shaped placeholders, then after a second 'Opening…'; Share and Download wait for the file", async () => {
    ready([both()]);
    s.fetch.mockReturnValue(new Promise(() => {}));
    view();
    expect(await screen.findByRole("heading", { level: 1, name: "Sample guide" })).toBeTruthy();
    expect(screen.getByTestId("skeletons")).toBeTruthy();
    expect(await screen.findByText(t.documents.reader.opening, {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.documents.reader.download })).toBeNull();
    expect(s.fetch).toHaveBeenCalledWith("/api/trip/documents/d1/files/en/v/1");
  });

  it("opened: the pages, the position, the language switch with both files, Download, and the opening recorded", async () => {
    ready([both()]);
    s.fetch.mockResolvedValue(pdf());
    view();
    expect(await screen.findByTestId("pages")).toBeTruthy();
    await waitFor(() => expect(s.opened).toHaveBeenCalledTimes(1));
    expect(screen.getByText("1 of 5")).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: t.documents.reader.language })).toBeTruthy();
    expect(screen.getByRole("button", { name: t.documents.reader.download })).toBeTruthy();
    expect(screen.getByRole("link", { name: t.documents.title })).toBeTruthy();
  });

  it("says what changed above the pages, as text; nothing without a line or with the switch off (R.11)", async () => {
    s.fetch.mockResolvedValue(pdf());
    ready([{ ...both(2), changeNote: "New <b>gate</b>" }]);
    view();
    expect(await screen.findByText("What changed: New <b>gate</b>")).toBeTruthy();
    cleanup();
    sw.on = false;
    view();
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(screen.queryByText(/What changed/)).toBeNull();
    cleanup();
    sw.on = true;
    ready([both(2)]);
    view();
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(screen.queryByText(/What changed/)).toBeNull();
  });

  it("failed: says so in words, with Retry and Download; Retry asks again", async () => {
    ready([both()]);
    s.fetch.mockResolvedValue({ ok: false, problem: "failed" });
    view();
    expect(await screen.findByText(t.documents.reader.failed)).toBeTruthy();
    expect(screen.getByText(t.documents.reader.failedBody)).toBeTruthy();
    expect(screen.getByRole("link", { name: t.documents.reader.download }).getAttribute("href")).toBe("/api/trip/documents/d1/files/en/v/1");
    fireEvent.click(screen.getByRole("button", { name: t.shell.retry }));
    await waitFor(() => expect(s.fetch).toHaveBeenCalledTimes(2));
  });

  it("a failed initial list load offers a list retry that opens the document", async () => {
    s.reload.mockImplementationOnce(async () => setList({ documents: null, status: "failed" }));
    s.reload.mockImplementationOnce(async () => ready([both()]));
    s.fetch.mockResolvedValue(pdf());
    view();
    expect(await screen.findByText(t.shell.loadFailed)).toBeTruthy();
    expect(screen.queryByTestId("skeletons")).toBeNull();
    expect(s.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: t.shell.retry }));
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(s.reload).toHaveBeenCalledTimes(2);
  });

  it.each(["ready", "failed"] as const)("a missing file whose URL stays the same after a %s refresh offers a manual retry", async (status) => {
    ready([both()]);
    s.reload.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => setList({ documents: [both()], status }));
    s.fetch.mockResolvedValueOnce({ ok: false, problem: "gone" }).mockResolvedValue(pdf());
    view();
    expect(await screen.findByText(t.documents.reader.failed)).toBeTruthy();
    expect(screen.queryByTestId("skeletons")).toBeNull();
    expect(s.fetch).toHaveBeenCalledTimes(1);
    expect(s.reload).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: t.shell.retry }));
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(s.fetch).toHaveBeenCalledTimes(2);
  });

  it("a missing file opens the replacement URL in the selected language", async () => {
    ready([both()]);
    s.reload.mockResolvedValueOnce(undefined);
    s.reload.mockImplementationOnce(async () => ready([doc([lang("en", "Sample guide", 1), lang("es-MX", "Guía de ejemplo", 2)])]));
    s.fetch.mockImplementation(async (url) => url === file("es-MX", 1).url ? { ok: false, problem: "gone" } : pdf());
    view();
    await screen.findByTestId("pages");
    fireEvent.click(screen.getByRole("radio", { name: "Español (México)" }));
    await waitFor(() => expect(s.fetch).toHaveBeenLastCalledWith(file("es-MX", 2).url));
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(s.fetch.mock.calls).toEqual([[file("en", 1).url], [file("es-MX", 1).url], [file("es-MX", 2).url]]);
  });

  it("a missing file whose document was removed shows the unavailable page", async () => {
    ready([both()]);
    s.reload.mockResolvedValueOnce(undefined);
    s.reload.mockImplementationOnce(async () => ready([]));
    s.fetch.mockResolvedValue({ ok: false, problem: "gone" });
    view();
    expect(await screen.findByRole("heading", { name: t.documents.notFound.title })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Sample guide" })).toBeNull();
    expect(s.fetch).toHaveBeenCalledTimes(1);
  });

  it("switching languages while a missing file refreshes leaves the new selection open", async () => {
    ready([both()]);
    const refresh = Promise.withResolvers<void>();
    s.reload.mockResolvedValueOnce(undefined).mockReturnValueOnce(refresh.promise);
    s.fetch.mockResolvedValueOnce({ ok: false, problem: "gone" }).mockResolvedValue(pdf());
    view();
    await waitFor(() => expect(s.reload).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("radio", { name: "Español (México)" }));
    expect(await screen.findByTestId("pages")).toBeTruthy();
    await act(async () => {
      ready([both(2)]);
      refresh.resolve();
    });
    expect(screen.getByTestId("pages")).toBeTruthy();
    expect(s.fetch.mock.calls).toEqual([[file("en", 1).url], [file("es-MX", 1).url]]);
  });

  it("one language only: no switch, and a notice when it is not the reader's language", async () => {
    ready([doc([lang("en", "Sample guide", null), lang("es-MX", "Guía de ejemplo", 1)])]);
    s.fetch.mockResolvedValue(pdf());
    view();
    expect(await screen.findByText(t.documents.reader.onlyIn(t.documents.lang["es-MX"]))).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: t.documents.reader.language })).toBeNull();
  });

  it("a title not in the reader's language: the other language's, marked with its lang", async () => {
    ready([doc([lang("es-MX", "Guía de ejemplo", 1)])]);
    s.fetch.mockResolvedValue(pdf());
    view();
    const h1 = await screen.findByRole("heading", { level: 1, name: "Guía de ejemplo" });
    expect(h1.getAttribute("lang")).toBe("es-MX");
  });

  it("a newer version while open: the page stays, a notice offers it, and it opens when asked", async () => {
    ready([both(1)]);
    s.fetch.mockResolvedValue(pdf());
    view();
    await screen.findByTestId("pages");
    expect(screen.queryByText(t.documents.reader.newer)).toBeNull();
    act(() => ready([both(2)]));
    expect(await screen.findByText(t.documents.reader.newer)).toBeTruthy();
    expect(s.fetch).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.documents.reader.showNewer })));
    await waitFor(() => expect(s.fetch).toHaveBeenLastCalledWith("/api/trip/documents/d1/files/en/v/2"));
  });

  it("a file that replaced the one this person opened before, in the same language: says a downloaded copy is out of date", async () => {
    const V1 = "2027-01-03T10:00:00.000Z";
    const V2 = "2027-01-13T10:00:00.000Z";
    const seenAs = (opened: Record<string, string>) => {
      localStorage.setItem(`${tripSettings().storagePrefix}.documents.seen.acc-1`, JSON.stringify({ visit: null, opened: { d1: opened } }));
      resetDocumentsSeen();
    };
    const replaced = doc([{ ...lang("en", "Sample guide", 2), file: { ...file("en", 2), updatedAt: V2 } }, lang("es-MX", "Guía de ejemplo", 1)]);
    seenAs({ en: V1 });
    ready([replaced]);
    s.fetch.mockResolvedValue(pdf());
    view();
    await screen.findByTestId("pages");
    expect(await screen.findByText(t.documents.reader.replacedSinceOpened)).toBeTruthy();
    // What is recorded is the file that was drawn: its language and its own time.
    expect(s.opened).toHaveBeenLastCalledWith("acc-1", "d1", "en", V2);
    // Opened at this version already: nothing to say.
    cleanup();
    seenAs({ en: V2 });
    view();
    await screen.findByTestId("pages");
    await waitFor(() => expect(s.opened).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(t.documents.reader.replacedSinceOpened)).toBeNull();
    // Only the other language's file was opened before: this one replaced nothing this person read.
    cleanup();
    seenAs({ "es-MX": V1 });
    view();
    await screen.findByTestId("pages");
    await waitFor(() => expect(s.opened).toHaveBeenCalledTimes(3));
    expect(screen.queryByText(t.documents.reader.replacedSinceOpened)).toBeNull();
  });

  it("a list that refreshes to a newer version under the reader: the version on screen is the one recorded, then the new one when shown", async () => {
    ready([both(1)]);
    s.fetch.mockResolvedValue(pdf());
    view();
    await screen.findByTestId("pages");
    await waitFor(() => expect(s.opened).toHaveBeenLastCalledWith("acc-1", "d1", "en", "2027-01-03T10:00:00.000Z"));
    const v2 = doc([{ ...lang("en", "Sample guide", 2), file: { ...file("en", 2), updatedAt: "2027-01-13T10:00:00.000Z" } }, lang("es-MX", "Guía de ejemplo", 1)]);
    act(() => ready([v2]));
    await screen.findByText(t.documents.reader.newer);
    expect(s.opened).not.toHaveBeenCalledWith("acc-1", "d1", "en", "2027-01-13T10:00:00.000Z");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.documents.reader.showNewer })));
    await waitFor(() => expect(s.opened).toHaveBeenLastCalledWith("acc-1", "d1", "en", "2027-01-13T10:00:00.000Z"));
    // They chose it knowing it is new: no second notice.
    expect(screen.queryByText(t.documents.reader.replacedSinceOpened)).toBeNull();
  });

  it("not available: one page for removed and not-for-you, with the way to all documents", async () => {
    ready([]);
    view();
    expect(await screen.findByRole("heading", { level: 1, name: t.documents.notFound.title })).toBeTruthy();
    expect(screen.getByText(t.documents.notFound.body)).toBeTruthy();
    expect(screen.getByRole("link", { name: t.documents.notFound.action }).getAttribute("href")).toBe("/documents");
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it("offline, a copy on this device: the pages, and a notice saying it is the saved copy", async () => {
    ready([both()]);
    s.fetch.mockResolvedValue({ ok: true, bytes: new ArrayBuffer(8), savedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    view();
    expect(await screen.findByTestId("pages")).toBeTruthy();
    expect(screen.getByText(/^Offline: this is the copy saved on this device/)).toBeTruthy();
  });

  it("offline, no copy: 'not saved on this device', the way to keep them all, and no button", async () => {
    ready([both()]);
    s.fetch.mockResolvedValue({ ok: false, problem: "offline" });
    view();
    expect(await screen.findByText(t.documents.reader.notSavedTitle)).toBeTruthy();
    expect(screen.getByText(t.documents.reader.notSavedHint)).toBeTruthy();
    expect(screen.queryByRole("button", { name: t.shell.retry })).toBeNull();
  });

  it("offline, this language not saved but the other is: says so, and offers to read the other", async () => {
    ready([both()]);
    s.saved = new Set(["/api/trip/documents/d1/files/es-MX/v/1"]);
    s.fetch.mockResolvedValue({ ok: false, problem: "offline" });
    view();
    expect(await screen.findByText(t.documents.reader.langNotSaved(t.documents.lang.en))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.documents.reader.readIn(t.documents.lang["es-MX"]) }));
    await waitFor(() => expect(s.fetch).toHaveBeenLastCalledWith("/api/trip/documents/d1/files/es-MX/v/1"));
  });
});
