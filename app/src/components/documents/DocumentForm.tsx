/**
 * The add and edit form for a trip document (docs/evidence/F.2/form.md): one `Dialog` sheet, cut by language (a title and a file for
 * each of the trip's languages), then who it is for and its Prepare topic. Edit shows each language's current file with Replace, and
 * Remove for owners, asked in the sheet first.
 *
 * Local checks come first and point at their field (a PDF by its first bytes, 15 MB, a title of 1 to 80 characters); the Worker's
 * refusals are said in the same words, under the file they are about or at the top of the sheet. Nothing here goes through the write
 * queue (F.2: an upload needs signal, said before anything is sent); the title, audience and topic changes of an edit are sent the same
 * direct way, so one Save is one outcome.
 */
import { Loader2, Paperclip, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Dialog, DialogCancel, useDirtyForm } from "@/components/Dialog";
import { ErrorSummary, type ErrorSummaryItem } from "@/components/ErrorSummary";
import { topicLabel } from "@/components/prepare/topics";
import { lang, t } from "@/i18n";
import { fmtDate } from "@/lib/dates";
import { useDeviceOnline } from "@/lib/device-online";
import { addDocument, changeDocument, documentTitle, problemWordKey, putDocumentFile, removeDocument, type DocumentProblem } from "@/lib/documents";
import { usePeople } from "@/lib/people";
import { useSwitch } from "@/lib/switches";
import { toast } from "@/lib/toast";
import type { Lang } from "@/shared/languages";
import { PrepTopic } from "@/shared/schema";
import { DOCUMENT_ACCEPT, DOCUMENT_NOTE_MAX, DOCUMENT_TITLE_MAX, type DocumentAudience, type DocumentChange, type TripDocument } from "@/shared/trip-documents";
import { tripSettings } from "@/shared/trip-settings";
import { formatSize, joinNames, langName, pickedFileProblem } from "./words";

/** From this many characters a quiet count shows under a title. */
const COUNT_FROM = 60;
/** And under "What changed?". */
const NOTE_COUNT_FROM = 110;

type Who = "all" | "some";
interface LangState {
  title: string;
  file: File | null;
  fileError: string | null;
}
/** A refusal said at the top of the sheet. */
type BoxProblem = "offline" | "tooMany" | "notSetUp" | "failed" | "changed" | "noPeople" | "noteNotSaved" | "noteOffline" | "noteChanged";

/** The trip's languages, the reader's own first (form.md: "the reader's own interface language first"). */
const formLangs = (): Lang[] => {
  const all = tripSettings().languages;
  const me = lang();
  return all.includes(me) ? [me, ...all.filter((l) => l !== me)] : [...all];
};

const titleProblem = (title: string, l: Lang, one: boolean): string | null => {
  const n = title.trim().length;
  if (n === 0) return one ? t.documents.problem.titleMissingOne : t.documents.problem.titleMissing(langName(l));
  if (n > DOCUMENT_TITLE_MAX) return t.documents.problem.titleLong(n);
  return null;
};

export function DocumentForm({
  open,
  doc,
  onClose,
  onDone,
}: {
  open: boolean;
  /** The document to edit; null adds one. */
  doc: TripDocument | null;
  onClose: () => void;
  /** After a save: the document's id (to put focus on its row), or null after a removal. */
  onDone: (id: string | null) => void;
}) {
  const people = usePeople();
  const ids = useId();
  const langs = formLangs();
  const one = langs.length === 1;
  const owner = !!people.me?.admin;
  const roster = people.roster.filter((p): p is { id: string; name: string } => !!p.id);
  const myId = people.myId;

  const [byLang, setByLang] = useState<Partial<Record<Lang, LangState>>>({});
  const [who, setWho] = useState<Who>("all");
  const [named, setNamed] = useState<string[]>([]);
  const [topic, setTopic] = useState<PrepTopic | "">("");
  const [note, setNote] = useState("");
  // A replacement went up in this sheet and its line has not been saved yet, so the line is still asked for (R.11).
  const [noteOwed, setNoteOwed] = useState(false);
  const noteOn = useSwitch("document-change-note");
  const [attempt, setAttempt] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [box, setBox] = useState<BoxProblem | null>(null);
  const [sending, setSending] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const generation = useRef(0);
  // The upload or save in flight: stopped when the sheet closes (Cancel, then Discard), so what was discarded never arrives (F.8).
  const inFlight = useRef<AbortController | null>(null);
  // What the request in flight has already stored, so a stop says what is there: the languages added, or other changes saved.
  const stored = useRef<{ langs: Lang[]; changed: boolean }>({ langs: [], changed: false });
  const deviceOnline = useDeviceOnline();
  const offlineNow = !deviceOnline || people.connection === "offline";
  const refs = useRef<Record<string, HTMLElement | null>>({});
  const { dirty, markClean } = useDirtyForm([byLang, who, named, topic, note].map((v) => JSON.stringify(v, (_k, x) => (x instanceof File ? x.name : x))));

  // Each opening starts from the document (or empty), with nothing to fix yet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an opening starts it again
  useEffect(() => {
    generation.current++;
    if (inFlight.current) {
      inFlight.current.abort();
      inFlight.current = null;
      if (!open) {
        const f = t.documents.form;
        const { langs: kept, changed } = stored.current;
        if (!doc) toast(kept.length ? f.stoppedAddedIn(joinNames(kept.map(langName))) : f.stopped);
        else toast(kept.length || changed ? f.stoppedSomeSaved : f.stoppedEdit);
      }
    }
    if (!open) return;
    const next: Partial<Record<Lang, LangState>> = {};
    for (const l of formLangs()) next[l] = { title: doc?.languages.find((x) => x.lang === l)?.title ?? "", file: null, fileError: null };
    setByLang(next);
    setWho(doc?.audience.kind === "named" ? "some" : "all");
    setNamed(doc?.audience.kind === "named" ? doc.audience.ids : myId ? [myId] : []);
    setTopic(doc?.topic ?? "");
    setNote("");
    setNoteOwed(false);
    stored.current = { langs: [], changed: false };
    setAttempt(0);
    setShowErrors(false);
    setBox(null);
    setSending(false);
    setConfirmRemove(false);
    markClean();
  }, [open, doc?.id]);

  // Leaving the page with the sheet open stops what it was sending, too.
  useEffect(() => () => inFlight.current?.abort(), []);

  const st = (l: Lang): LangState => byLang[l] ?? { title: "", file: null, fileError: null };
  const patch = (l: Lang, p: Partial<LangState>) => setByLang((s) => ({ ...s, [l]: { ...st(l), ...s[l], ...p } }));
  const current = (l: Lang) => doc?.languages.find((x) => x.lang === l && x.file)?.file ?? null;

  /** A file that is there is being replaced (never when adding a document): the one time "What changed?" is asked (R.11). */
  const replacing = noteOn && !!doc && (noteOwed || langs.some((l) => st(l).file && current(l)));

  // ---------- what is wrong, by field ----------
  const titleErr = (l: Lang): string | null => {
    const n = st(l).title.trim().length;
    if (n > DOCUMENT_TITLE_MAX) return t.documents.problem.titleLong(n); // said live, once past 80
    return showErrors ? titleProblem(st(l).title, l, one) : null;
  };
  const anyFile = langs.some((l) => st(l).file || current(l));
  const noFile = (l: Lang): string | null => (!doc && !anyFile && l === langs[0] ? (one ? t.documents.problem.noFileOne : t.documents.problem.noFile) : null);
  const fileErr = (l: Lang): string | null => st(l).fileError ?? (showErrors ? noFile(l) : null);
  const peopleErr = showErrors && who === "some" && named.length === 0 ? t.documents.problem.noPeople : null;

  const problems = (): ErrorSummaryItem[] => {
    const items: ErrorSummaryItem[] = [];
    for (const l of langs) {
      const tp = titleProblem(st(l).title, l, one);
      if (tp) items.push({ label: one ? t.documents.form.titleLabel : `${t.documents.form.titleLabel} (${langName(l)})`, message: tp, target: () => refs.current[`title-${l}`] });
      const fp = st(l).fileError ?? noFile(l);
      if (fp) items.push({ label: one ? t.documents.form.fileLabel : `${t.documents.form.fileLabel} (${langName(l)})`, message: fp, target: () => refs.current[`file-${l}`] });
    }
    if (who === "some" && named.length === 0) items.push({ label: t.documents.form.whoLabel, message: t.documents.problem.noPeople, target: () => refs.current.who });
    return items;
  };

  /** A Worker refusal: under the file it is about when it is about a file, else at the top of the sheet. */
  const sayProblem = (p: DocumentProblem, fileLang?: Lang) => {
    const key = problemWordKey(p);
    const file = fileLang ? st(fileLang).file : null;
    if ((key === "notPdf" || key === "tooBig") && fileLang && file) {
      patch(fileLang, { fileError: key === "notPdf" ? t.documents.problem.notPdf(file.name) : t.documents.problem.tooBig(file.name, formatSize(file.size)) });
      setTimeout(() => refs.current[`file-${fileLang}`]?.focus(), 0);
      return;
    }
    setBox(key === "noPeople" ? "noPeople" : key === "offline" || key === "tooMany" || key === "notSetUp" || key === "changed" ? key : "failed");
  };

  /** The "what changed" line was refused after its file was stored: says why, and that the file is saved (the general words say nothing is). */
  const sayLineProblem = (p: DocumentProblem) => {
    const key = problemWordKey(p);
    if (key === "offline") setBox("noteOffline");
    else if (key === "changed") setBox("noteChanged");
    else if (key === "failed" || key === "tooMany" || key === "notSetUp") setBox("noteNotSaved");
    else sayProblem(p);
  };

  const audience = (): DocumentAudience => (who === "some" ? { kind: "named", ids: named } : { kind: "travelers" });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setBox(null);
    const wrong = problems();
    if (wrong.length) {
      setShowErrors(true);
      setAttempt((n) => n + 1);
      return;
    }
    setShowErrors(false);
    if (offlineNow) {
      setBox(noteOwed && note.trim() && !langs.some((l) => st(l).file) ? "noteOffline" : "offline");
      return;
    }
    const mine = ++generation.current;
    const ac = new AbortController();
    inFlight.current = ac;
    const { signal } = ac;
    setSending(true);
    const titles = Object.fromEntries(langs.map((l) => [l, st(l).title.trim()]));
    const topicValue = topic || null;
    if (!doc) {
      const files = Object.fromEntries(langs.filter((l) => st(l).file).map((l) => [l, st(l).file as File]));
      const first = langs.find((l) => st(l).file)!;
      const r = await addDocument({ files, titles, audience: audience(), topic: topicValue, first, signal, onStored: (_d, l) => void stored.current.langs.push(l) });
      if (generation.current !== mine) return;
      inFlight.current = null;
      setSending(false);
      if (!r.ok) return sayProblem(r.problem, first);
      const failed = r.value.failed.map((f) => f.lang);
      if (failed.length) {
        const sent = langs.filter((l) => st(l).file && !failed.includes(l));
        toast(t.documents.form.partial(joinNames(sent.map(langName)), joinNames(failed.map(langName))));
      } else toast.success(t.documents.form.added);
      onDone(r.value.doc.id);
      return;
    }
    // Edit: the titles, who and topic first (one request), then each file picked to replace or add.
    const change: DocumentChange = {};
    if (langs.some((l) => titles[l] !== (doc.languages.find((x) => x.lang === l)?.title ?? ""))) change.titles = titles;
    const was = doc.audience;
    const now = audience();
    if (was.kind !== now.kind || (was.kind === "named" && now.kind === "named" && [...was.ids].sort().join() !== [...now.ids].sort().join())) change.audience = now;
    if ((doc.topic ?? null) !== topicValue) change.topic = topicValue;
    const picked = langs.filter((l) => st(l).file);
    const line = replacing ? note.replace(/\s+/g, " ").trim() : "";
    // Saving again after only the line failed: every file is up, so the line goes with whatever else changed.
    if (line && !picked.length) change.changeNote = line;
    if (Object.keys(change).length) {
      const r = await changeDocument(doc.id, change, { signal });
      if (r.ok) stored.current.changed = true;
      if (generation.current !== mine) return;
      if (!r.ok) {
        inFlight.current = null;
        setSending(false);
        return change.changeNote ? sayLineProblem(r.problem) : sayProblem(r.problem);
      }
    }
    for (const l of picked) {
      const file = st(l).file as File;
      const replaces = !!current(l);
      const r = await putDocumentFile(doc.id, l, file, undefined, { signal });
      if (r.ok) stored.current.langs.push(l);
      if (generation.current !== mine) return;
      if (!r.ok) {
        inFlight.current = null;
        setSending(false);
        return sayProblem(r.problem, l);
      }
      // It is up: saving again must not send it twice.
      if (replaces) setNoteOwed(true);
      patch(l, { file: null });
    }
    // The line, once for the whole save and after the files, each of which cleared the old one. In the request's body: an address is logged.
    if (line && picked.length) {
      const r = await changeDocument(doc.id, { changeNote: line }, { signal });
      if (generation.current !== mine) return;
      if (!r.ok) {
        inFlight.current = null;
        setSending(false);
        return sayLineProblem(r.problem);
      }
    }
    inFlight.current = null;
    setSending(false);
    toast.success(t.documents.form.saved);
    onDone(doc.id);
  };

  const remove = async () => {
    if (!doc || sending) return;
    const mine = ++generation.current;
    setSending(true);
    const r = await removeDocument(doc.id);
    if (generation.current !== mine) return;
    setSending(false);
    if (!r.ok) {
      setConfirmRemove(false);
      return sayProblem(r.problem);
    }
    toast.success(t.documents.form.removed);
    onDone(null);
  };

  const pick = async (l: Lang, file: File | undefined) => {
    if (!file) return;
    const problem = await pickedFileProblem(file);
    patch(l, problem ? { file: null, fileError: problem } : { file, fileError: null });
  };

  const f = t.documents.form;
  const sendingWords = sending ? (doc && !langs.some((l) => st(l).file) ? f.saving : f.uploadingPlain) : null;
  const shownBox: BoxProblem | null = box ?? (offlineNow ? "offline" : null);
  const errorItems = showErrors ? problems() : [];
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={doc ? f.titleEdit : f.titleAdd}
      dirty={dirty}
      footer={
        <>
          <DialogCancel />
          {/* While sending, the button keeps its full colour with a turning mark (a dimmed one reads as broken), and refuses a
              second press; while Remove is being asked, Save waits for that answer. No percentage: see docs/evidence/F.8. */}
          <button
            type="submit"
            form={`${ids}-form`}
            className={`btn btn-primary ${sending ? "cursor-progress" : ""}`}
            disabled={confirmRemove && !sending}
            aria-disabled={sending || undefined}
          >
            {sending && <Loader2 size={16} className="animate-spin motion-reduce:animate-none" aria-hidden />}
            {sendingWords ?? (doc ? f.submitEdit : f.submitAdd)}
          </button>
        </>
      }
    >
      <form id={`${ids}-form`} onSubmit={submit} noValidate className="grid gap-6">
        {!doc && <p className="text-sm text-ink-2">{one ? f.introOne : f.intro}</p>}
        {attempt > 0 && errorItems.length > 0 && <ErrorSummary key={attempt} items={errorItems} />}
        {shownBox && (
          <p role="alert" className="problem-box problem px-3 py-2.5 text-sm">
            {t.documents.problem[shownBox]}
          </p>
        )}
        <span role="status" className="sr-only">
          {sendingWords ?? ""}
        </span>
        <fieldset disabled={sending} className="contents">
          {langs.map((l) => {
            const s = st(l);
            const tErr = titleErr(l);
            const fErr = fileErr(l);
            const cur = current(l);
            const n = s.title.trim().length;
            const tid = `${ids}-title-${l}`;
            const fid = `${ids}-file-${l}`;
            const Wrap = one ? "div" : "fieldset";
            return (
              <Wrap key={l} className="grid gap-4">
                {!one && <legend className="mb-4 font-display text-lead font-medium text-ink">{f.groupIn(langName(l))}</legend>}
                <div className="grid gap-1">
                  <label className="label" htmlFor={tid}>
                    {f.titleLabel}
                  </label>
                  <p id={`${tid}-help`} className="text-meta text-ink-3">
                    {!one && l !== lang() ? f.titleWhy(langName(l)) : f.titleHelp}
                  </p>
                  <input
                    ref={(el) => {
                      refs.current[`title-${l}`] = el;
                    }}
                    id={tid}
                    lang={l}
                    className="field w-full"
                    value={s.title}
                    onChange={(e) => patch(l, { title: e.target.value })}
                    aria-invalid={!!tErr}
                    aria-required
                    aria-describedby={`${tid}-help${n >= COUNT_FROM ? ` ${tid}-count` : ""}${tErr ? ` ${tid}-err` : ""}`}
                  />
                  {n >= COUNT_FROM && (
                    <p id={`${tid}-count`} className="text-meta text-ink-3">
                      {f.titleCount(n)}
                    </p>
                  )}
                  {tErr && (
                    <p id={`${tid}-err`} className="text-sm problem">
                      {tErr}
                    </p>
                  )}
                </div>
                <div className="grid justify-items-start gap-1">
                  <span className="label" id={`${fid}-label`}>
                    {f.fileLabel}
                  </span>
                  {cur && !s.file ? (
                    <p id={`${fid}-help`} className="text-sm text-ink-2">
                      {f.current(formatSize(cur.size), fmtDate(cur.updatedAt.slice(0, 10)))}
                    </p>
                  ) : doc && !cur && !s.file ? (
                    <p id={`${fid}-help`} className="text-sm text-ink-2">
                      {f.noFileYet(langName(l))}
                    </p>
                  ) : (
                    <p id={`${fid}-help`} className="text-meta text-ink-3">
                      {f.fileHelp}
                    </p>
                  )}
                  {s.file && (
                    <p className="text-sm text-ink [overflow-wrap:anywhere]">
                      {s.file.name} · {formatSize(s.file.size)}
                    </p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                  <label
                    className={`btn ${cur || s.file ? "btn-secondary btn-sm" : "btn-secondary"} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${sending ? "pointer-events-none opacity-50" : "cursor-pointer"}`}
                  >
                    {!cur && !s.file && <Paperclip size={16} aria-hidden />}
                    {cur && !s.file ? f.replace : s.file ? f.chooseAnother : f.choose}
                    <input
                      ref={(el) => {
                        refs.current[`file-${l}`] = el;
                      }}
                      id={fid}
                      type="file"
                      accept={DOCUMENT_ACCEPT}
                      className="sr-only"
                      aria-label={cur && !s.file ? f.replaceLabel(langName(l)) : undefined}
                      aria-invalid={!!fErr}
                      aria-describedby={`${fid}-help${fErr ? ` ${fid}-err` : ""}`}
                      onChange={(e) => {
                        void pick(l, e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                    {s.file && cur && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => patch(l, { file: null, fileError: null })}>
                        {f.keepCurrent}
                      </button>
                    )}
                  </div>
                  {s.file && cur && <p className="text-meta text-ink-2">{f.replaceNote}</p>}
                  {fErr && (
                    <p id={`${fid}-err`} className="text-sm problem">
                      {fErr}
                    </p>
                  )}
                </div>
              </Wrap>
            );
          })}

          {replacing && (
            <div className="grid gap-1">
              <label className="label" htmlFor={`${ids}-note`}>
                {f.noteLabel}
              </label>
              <p id={`${ids}-note-help`} className="text-meta text-ink-3">
                {f.noteHelp}
              </p>
              <input
                id={`${ids}-note`}
                className="field w-full"
                maxLength={DOCUMENT_NOTE_MAX}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                aria-describedby={`${ids}-note-help${note.length >= NOTE_COUNT_FROM ? ` ${ids}-note-count` : ""}`}
              />
              {note.length >= NOTE_COUNT_FROM && (
                <p id={`${ids}-note-count`} className="text-meta text-ink-3">
                  {f.noteCount(note.length)}
                </p>
              )}
            </div>
          )}

          {/* The questions about the whole document, parted by a hairline from the last language's group (F.8). */}
          <div className="grid gap-6 border-t border-line pt-6">
          <fieldset className="grid gap-2">
            <legend className="label mb-1">{f.whoLabel}</legend>
            <label className="choice">
              <input type="radio" name={`${ids}-who`} checked={who === "all"} onChange={() => setWho("all")} />
              <span className="font-medium">{f.whoAll}</span>
            </label>
            <label className="choice">
              <input
                ref={(el) => {
                  refs.current.who = el;
                }}
                type="radio"
                name={`${ids}-who`}
                checked={who === "some"}
                onChange={() => setWho("some")}
                aria-invalid={!!peopleErr}
                aria-describedby={peopleErr ? `${ids}-who-err` : undefined}
              />
              <span className="font-medium">{f.whoSome}</span>
            </label>
            {who === "some" && (
              <div className="grid gap-1 pl-4">
                {[...roster.filter((p) => p.id === myId), ...roster.filter((p) => p.id !== myId)].map((p) => (
                  <label key={p.id} className="flex min-h-11 items-center gap-3 text-copy text-ink">
                    <input
                      type="checkbox"
                      checked={named.includes(p.id)}
                      onChange={(e) => setNamed((xs) => (e.target.checked ? [...xs, p.id] : xs.filter((x) => x !== p.id)))}
                    />
                    {p.id === myId ? f.you(p.name) : p.name}
                  </label>
                ))}
                <p className="text-meta text-ink-2">{f.whoSomeHelp}</p>
                {peopleErr && (
                  <p id={`${ids}-who-err`} className="text-sm problem">
                    {peopleErr}
                  </p>
                )}
              </div>
            )}
          </fieldset>

          <div className="grid gap-1">
            <label className="label" htmlFor={`${ids}-topic`}>
              {f.topicLabel}
            </label>
            <p id={`${ids}-topic-help`} className="text-meta text-ink-3">
              {f.topicHelp}
            </p>
            <select id={`${ids}-topic`} className="field w-full" value={topic} onChange={(e) => setTopic(e.target.value as PrepTopic | "")} aria-describedby={`${ids}-topic-help`}>
              <option value="">{f.topicNone}</option>
              {PrepTopic.options.map((k) => (
                <option key={k} value={k}>
                  {topicLabel(k)}
                </option>
              ))}
            </select>
          </div>
          </div>
        </fieldset>

        {doc && owner && (
          <div className="border-t border-line pt-4">
            {confirmRemove ? (
              <div role="group" aria-labelledby={`${ids}-remove-q`} className="rounded-xl bg-sunken p-4">
                <p id={`${ids}-remove-q`} className="text-copy font-medium text-ink [overflow-wrap:anywhere]">
                  {f.removeConfirm(documentTitle(doc, lang()).title)}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" className="btn btn-secondary" onClick={() => void remove()} disabled={sending}>
                    {f.removeYes}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setConfirmRemove(false)} disabled={sending}>
                    {f.removeNo}
                  </button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn btn-ghost text-ink" onClick={() => setConfirmRemove(true)} disabled={sending}>
                <Trash2 size={16} aria-hidden /> {f.remove}
              </button>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}
