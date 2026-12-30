/**
 * One document (`/documents/:id`), read inside the app (roadmap F.5; docs/evidence/F.2/reader.md). The file in the reader's language
 * (or the one it has), drawn by PDF.js a page at a time; Back to where the person came from; the language switch when there are two
 * files; Share on a phone, Download and Print on a laptop.
 *
 * What is on screen never changes under someone reading it: a newer version, found when the list is asked again (on opening, when the
 * app comes back to the front, when the connection returns), is offered in a notice; a document removed meanwhile can be finished.
 * Removed and not-for-you are one "not available" page, so a named document's existence is never told.
 */
import { CloudOff, Download, FileWarning, Info, Languages, Printer, RefreshCw, RotateCw, Share2, Trash2, ZoomIn } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link, useParams } from "react-router";
import { useWide } from "@/components/Back";
import { EmptyState } from "@/components/EmptyState";
import { LoadError } from "@/components/LoadError";
import { DocumentPages, PageSkeletons, type DocumentPagesHandle } from "@/components/documents/DocumentPages";
import { ReaderFrame, ReaderNotice } from "@/components/documents/ReaderFrame";
import { LanguagePicker } from "@/components/ui/LanguagePicker";
import { t, useLang } from "@/i18n";
import { fetchDocumentFile } from "@/lib/document-file";
import { canShareFile, documentFileName, downloadFile, readerBack, shareFile } from "@/lib/document-reader";
import { documentFileFor, documentFileLangs, documentTitle, fileReplacedSinceOpened, markDocumentOpened, readDocumentsSeen, useDocuments } from "@/lib/documents";
import { timeAgo } from "@/lib/dates";
import { useNavMode } from "@/lib/nav-phase";
import { savedDocumentUrls, subscribeSavedDocuments } from "@/lib/offline-documents";
import { usePeople } from "@/lib/people";
import { settingsOrigin } from "@/lib/settings-origin";
import { useSwitch } from "@/lib/switches";
import { toast } from "@/lib/toast";
import type { Lang } from "@/shared/languages";
import type { TripDocument } from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";

/** The file on screen: which language, which version (and `at`, its `updatedAt`, which the person's marks name it by), and where it opened. */
interface Shown {
  lang: Lang;
  url: string;
  version: number;
  at: string;
  startPage: number;
}
type FileView =
  | { state: "opening"; progress: { done: number; total: number } | null }
  /** `savedAt`: shown from the copy on this device (no signal), saved then. */
  | { state: "open"; bytes: ArrayBuffer; savedAt?: string | null }
  | { state: "gone"; shown: Shown }
  | { state: "failed" }
  | { state: "offline" };

const MB = (n: number) => (n / 1_000_000).toFixed(1);

export default function DocumentReaderPage() {
  const { id = "" } = useParams();
  return <DocumentReader key={id} id={id} />;
}

function DocumentReader({ id }: { id: string }) {
  const { lang: ui } = useLang();
  const people = usePeople();
  const wide = useWide();
  const mode = useNavMode();
  // Where the person came from: read before the shell records this page (lib/settings-origin.ts).
  const [origin] = useState(() => settingsOrigin());
  const back = readerBack(origin, mode);
  const { documents, status, reload } = useDocuments();
  const noteOn = useSwitch("document-change-note");
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  // The list is asked again on opening, so the version opened is the current one.
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let live = true;
    void reloadRef.current().finally(() => live && setFresh(true));
    return () => {
      live = false;
    };
  }, []);
  // And when the app comes back to the front or the connection returns: a newer version or a removal is noticed while reading.
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && void reloadRef.current();
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, []);

  const listed = documents?.find((d) => d.id === id) ?? null;
  // The document as last listed: a removal while it is open keeps its title and the copy on screen.
  const last = useRef<TripDocument | null>(null);
  if (listed) last.current = listed;
  const doc = listed ?? last.current;

  const [shown, setShown] = useState<Shown | null>(null);
  const [view, setView] = useState<FileView>({ state: "opening", progress: null });
  const [attempt, setAttempt] = useState(0);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [slow, setSlow] = useState(false);
  const pagesRef = useRef<DocumentPagesHandle>(null);
  const [well, setWell] = useState<HTMLDivElement | null>(null);

  // Start in the reader's language, then prefer the same language if a 404 calls for a replacement.
  const fileGone = view.state === "gone" && view.shown === shown;
  const candidate = fresh && listed && (!shown || (fileGone && status === "ready")) ? documentFileFor(listed, ui, shown?.lang) : null;
  const nextFile = candidate && candidate.file.url !== shown?.url ? candidate : null;
  useEffect(() => {
    if (!nextFile) return;
    setShown({ lang: nextFile.lang, url: nextFile.file.url, version: nextFile.file.version, at: nextFile.file.updatedAt, startPage: shown?.startPage ?? 1 });
  }, [nextFile, shown]);

  // Fetch the file on screen (again on Retry: attempt).
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is Retry
  useEffect(() => {
    if (!shown) return;
    const ac = new AbortController();
    setView({ state: "opening", progress: null });
    setTotal(0);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), 1000);
    // Kept on this device the first time it is opened (roadmap F.6): never for a follower, who never reaches this page anyway.
    const onProgress = (done: number, size: number) => {
      if (!ac.signal.aborted) setView({ state: "opening", progress: { done, total: size } });
    };
    void fetchDocumentFile(shown.url, { keep: people.isTraveler, onProgress, signal: ac.signal })
      .then(async (r) => {
        if (ac.signal.aborted) return;
        if (r.ok) setView({ state: "open", bytes: r.bytes, savedAt: r.savedAt });
        else if (r.problem === "gone") {
          // Only the current version is served. Compare against the list after it has refreshed.
          await reloadRef.current();
          if (!ac.signal.aborted) setView({ state: "gone", shown });
        } else setView({ state: r.problem === "offline" ? "offline" : "failed" });
      })
      .catch(() => {
        if (!ac.signal.aborted) setView({ state: "failed" });
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      ac.abort();
      window.clearTimeout(timer);
    };
  }, [shown, attempt, people.isTraveler]);

  // What this person had opened before this reading, taken once the list (and their marks with it) has been asked again and before
  // this reading is recorded: a file that replaced the one they opened is said so once, because a copy they downloaded or shared
  // from the old one is not replaced by anything the app does (issue 85).
  const before = useRef<{ key: string; seen: ReturnType<typeof readDocumentsSeen> } | null>(null);
  const beforeKey = `${people.myId ?? ""}/${id}`;
  if (before.current && before.current.key !== beforeKey) before.current = null;
  if (!before.current && fresh) before.current = { key: beforeKey, seen: readDocumentsSeen(people.myId) };

  // The file that was drawn is the one recorded: the list may already hold a newer version this person has not seen.
  const markOpened = useCallback(() => {
    if (shown) markDocumentOpened(people.myId, id, shown.lang, shown.at);
  }, [people.myId, id, shown]);

  // ---- what to say ----
  const notFound = fresh && status === "ready" && (!doc || ((!shown || fileGone) && !candidate));
  const removed = fresh && status === "ready" && !listed && !!doc && view.state === "open";
  const langs = doc ? documentFileLangs(doc) : [];
  const current = shown && listed ? listed.languages.find((l) => l.lang === shown.lang)?.file : null;
  const newer = !!shown && !!current && current.version > shown.version && view.state === "open";
  const replacedSinceOpened = !!shown && !!before.current && view.state === "open" && fileReplacedSinceOpened(before.current.seen, id, shown.lang, shown.at);
  // The title of the file being read: after switching to the other language, its own title (marked with its `lang`).
  const title = doc ? documentTitle(doc, shown?.lang ?? ui) : null;
  const name = title?.title ?? "";
  // Offline with no copy of this language's file: is the other language's current file here?
  const savedUrls = useSyncExternalStore(subscribeSavedDocuments, savedDocumentUrls, () => null);
  const otherSaved =
    view.state === "offline" && doc && shown ? (doc.languages.find((l) => l.lang !== shown.lang && l.file && savedUrls?.has(l.file.url)) ?? null) : null;

  const file = useMemo(() => (view.state === "open" ? new File([view.bytes], documentFileName(name), { type: "application/pdf" }) : null), [view, name]);
  const share = file && !wide && canShareFile(file);

  const switchTo = (l: Lang) => {
    if (!doc || l === shown?.lang) return;
    const f = documentFileFor(listed ?? doc, ui, l);
    // The other file at the same page when it has that many (DocumentPages starts at page 1 otherwise).
    if (f) setShown({ lang: f.lang, url: f.file.url, version: f.file.version, at: f.file.updatedAt, startPage: page });
  };

  const onShare = async () => {
    if (!file) return;
    const r = await shareFile(file, name);
    if (r === "failed") {
      toast.error(t.documents.reader.shareFailed);
      downloadFile(file, file.name);
    }
  };

  // ---- Print (laptop): every page drawn as a picture into a print-only column, then the browser's print. No frame: the CSP has none.
  const [printing, setPrinting] = useState<string[] | null>(null);
  const onPrint = async () => {
    const pdf = pagesRef.current?.file();
    if (!pdf || printing) return;
    const urls: string[] = [];
    setPrinting([]);
    try {
      await pdf.print((u) => urls.push(u));
      setPrinting(urls);
    } catch {
      urls.forEach((u) => URL.revokeObjectURL(u));
      setPrinting(null);
      toast.error(t.documents.reader.printFailed);
    }
  };
  useEffect(() => {
    if (!printing?.length) return;
    const done = () => {
      for (const u of printing) URL.revokeObjectURL(u);
      setPrinting(null);
    };
    window.addEventListener("afterprint", done, { once: true });
    // The pictures are blob addresses already decoded in memory; one frame lets them lay out before the print dialog.
    const raf = requestAnimationFrame(() => window.print());
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  // ---- the frame's controls ----
  const switcher =
    langs.length > 1 && !notFound && !removed && shown ? (
      <LanguagePicker langs={langs} value={shown.lang} onChange={switchTo} label={t.documents.reader.language} phoneCodes />
    ) : null;
  const handOn = file && !removed && (
    <>
      {share ? (
        <button type="button" onClick={onShare} aria-label={t.documents.reader.shareLabel} className="btn btn-secondary btn-sm">
          <Share2 size={16} aria-hidden /> {t.documents.reader.share}
        </button>
      ) : (
        <button type="button" onClick={() => downloadFile(file, file.name)} className="btn btn-secondary btn-sm">
          <Download size={16} aria-hidden /> {t.documents.reader.download}
        </button>
      )}
      {wide && (
        <button type="button" onClick={onPrint} disabled={!!printing || !total} aria-busy={!!printing} className="btn btn-secondary btn-sm">
          <Printer size={16} aria-hidden /> {printing ? t.documents.reader.printing : t.documents.reader.print}
        </button>
      )}
    </>
  );

  const position = total ? (wide ? t.documents.reader.page(page, total) : t.documents.reader.pageShort(page, total)) : "";
  // On a touch screen, the first document this device opens says once that the page can be made bigger (F.8): an A4 page fits a
  // phone at about a third of its size, and pinch and double tap are not visible.
  const zoomHint = useZoomHint(!wide && view.state === "open");

  // ---- the well ----
  let body: ReactNode;
  if (notFound)
    body = (
      <div className="mx-auto max-w-[52rem] p-4">
        <EmptyState
          heading="h1"
          title={t.documents.notFound.title}
          body={t.documents.notFound.body}
          action={
            <Link to="/documents" className="btn btn-secondary">
              {t.documents.notFound.action}
            </Link>
          }
        />
      </div>
    );
  else if (!doc && status === "offline" && fresh)
    body = <NotSaved />;
  else if (!doc && status === "failed" && fresh)
    body = (
      <div className="mx-auto max-w-[52rem] p-4">
        <LoadError onRetry={reload} />
      </div>
    );
  else if (!doc || !shown || nextFile || (view.state === "gone" && !fileGone)) body = <PageSkeletons />;
  else if (view.state === "offline" && otherSaved)
    body = (
      <ReaderNotice
        icon={<CloudOff size={16} aria-hidden />}
        action={
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => switchTo(otherSaved.lang)}>
            {t.documents.reader.readIn(t.documents.lang[otherSaved.lang])}
          </button>
        }
      >
        {t.documents.reader.langNotSaved(t.documents.lang[shown.lang])}
      </ReaderNotice>
    );
  else if (view.state === "offline") body = <NotSaved />;
  else if (view.state === "failed" || view.state === "gone")
    body = (
      <div className="mx-auto max-w-[52rem] p-4">
        <div role="alert" className="flex flex-col items-center rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center">
          <FileWarning size={24} className="text-ink-3" aria-hidden />
          <p className="mt-2 font-medium text-ink">{t.documents.reader.failed}</p>
          <p className="mt-1 max-w-sm text-sm leading-relaxed text-ink-2">{t.documents.reader.failedBody}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="btn btn-secondary">
              <RotateCw size={16} aria-hidden /> {t.shell.retry}
            </button>
            {view.state === "failed" && (
              <a href={shown.url} download={documentFileName(name)} className="btn btn-ghost">
                <Download size={16} aria-hidden /> {t.documents.reader.download}
              </a>
            )}
          </div>
        </div>
      </div>
    );
  else
    body = (
      <>
        {newer && (
          <ReaderNotice
            icon={<RefreshCw size={16} aria-hidden />}
            action={
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => current && setShown({ lang: shown.lang, url: current.url, version: current.version, at: current.updatedAt, startPage: page })}>
                {t.documents.reader.showNewer}
              </button>
            }
          >
            {t.documents.reader.newer}
          </ReaderNotice>
        )}
        {replacedSinceOpened && <ReaderNotice icon={<RefreshCw size={16} aria-hidden />}>{t.documents.reader.replacedSinceOpened}</ReaderNotice>}
        {noteOn && !removed && doc.changeNote && (
          <ReaderNotice icon={<Info size={16} aria-hidden />}>
            <span className="[overflow-wrap:anywhere]">{t.documents.changed(doc.changeNote)}</span>
          </ReaderNotice>
        )}
        {view.state === "open" && view.savedAt && <ReaderNotice icon={<CloudOff size={16} aria-hidden />}>{t.documents.reader.savedCopy(timeAgo(view.savedAt))}</ReaderNotice>}
        {removed && <ReaderNotice icon={<Trash2 size={16} aria-hidden />}>{t.documents.reader.removed}</ReaderNotice>}
        {langs.length === 1 && langs[0] !== ui && <ReaderNotice icon={<Languages size={16} aria-hidden />}>{t.documents.reader.onlyIn(t.documents.lang[langs[0]])}</ReaderNotice>}
        {zoomHint && view.state === "open" && <ReaderNotice icon={<ZoomIn size={16} aria-hidden />}>{t.documents.reader.zoomHint}</ReaderNotice>}
        {view.state === "open" ? (
          <DocumentPages
            key={shown.url}
            ref={pagesRef}
            bytes={view.bytes}
            root={well}
            startPage={shown.startPage}
            onPages={setTotal}
            onPage={setPage}
            onShown={markOpened}
            onFailed={() => setView({ state: "failed" })}
          />
        ) : (
          <>
            {slow && (
              <p role="status" className="pt-3 text-center text-sm text-ink-3">
                {view.progress ? t.documents.reader.downloading(MB(view.progress.done), MB(view.progress.total)) : t.documents.reader.opening}
              </p>
            )}
            <PageSkeletons />
          </>
        )}
      </>
    );

  // The frame is fixed to the screen. It is put straight into <main>: the page's own wrapper animates in with a transform, and a
  // transformed ancestor would hold a fixed element inside itself instead of the screen.
  const host = typeof document === "undefined" ? null : (document.getElementById("main-content") ?? document.body);
  const frame = (
      <ReaderFrame
        wide={wide}
        back={back}
        title={notFound ? "" : name}
        titleLang={title && title.lang !== ui ? title.lang : undefined}
        position={position}
        hasControls={!!switcher || !!handOn}
        positionLabel={total ? t.documents.reader.page(page, total) : ""}
        controls={
          <>
            {switcher}
            {handOn}
          </>
        }
        wellRef={setWell}
        wellLabel={(!notFound && name) || t.documents.title}
      >
        {body}
      </ReaderFrame>
  );
  return (
    <>
      {host ? createPortal(frame, host) : frame}
      {printing && (
        <div className="document-print" aria-hidden>
          {printing.map((u) => (
            <img key={u} src={u} alt="" />
          ))}
        </div>
      )}
    </>
  );
}

const ZOOM_HINT_KEY = () => `${tripSettings().storagePrefix}.documents.zoomHint`;
/** True for the document view in which the hint is first shown on this device (a touch screen), then never again. */
function useZoomHint(ready: boolean): boolean {
  const [show] = useState(() => {
    try {
      return typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches && !localStorage.getItem(ZOOM_HINT_KEY());
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!show || !ready) return;
    try {
      localStorage.setItem(ZOOM_HINT_KEY(), "1");
    } catch {
      // No storage: the hint shows again next time, which is harmless.
    }
  }, [show, ready]);
  return show && ready;
}

/** Offline, and no copy of this file on this device. Nothing here can fix it until there is signal, so there is no button. */
function NotSaved() {
  return (
    <div className="mx-auto max-w-[52rem] p-4">
      <EmptyState title={t.documents.reader.notSavedTitle} body={<>{t.documents.reader.notSavedBody} <span className="mt-2 block">{t.documents.reader.notSavedHint}</span></>} />
    </div>
  );
}
