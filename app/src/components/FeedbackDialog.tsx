/**
 * The "Send feedback" form (roadmap U.7), one for the portal and for every trip. It knows nothing of either: the host gives it the words
 * (i18n/*\/feedback.ts), where the person is (`where`) and how to send (`send`), so it imports no trip settings and no trip catalogue.
 *
 * It SHOWS what will be sent with the person's words, as a list, before they send: the page and open item (when they leave "Include the
 * page I'm on" on), the app's version, language, role, device, browser, screen width, connection and the time. That list is the context
 * object that is sent, built when the form opens, so what is shown is what goes. It is never an email address, a name or anything on the page.
 *
 * Touch targets are 44 px, fields have labels, the error sits beside its field, and focus goes to the first field.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { feedback as FeedbackText } from "@/i18n/en/feedback";
import { gatherContext, newReportId, type Where } from "@/lib/feedback-context";
import { FEEDBACK_EXPECTED_MAX, FEEDBACK_TEXT_MAX, type FeedbackBody, type FeedbackContext, type FeedbackKind } from "@/shared/feedback";
import { iconOnly } from "@/components/ui/iconOnly";

/** Why a send did not go, for the words under the form. */
export class FeedbackError extends Error {
  constructor(readonly reason: "limit" | "offline" | "failed") {
    super(reason);
  }
}

/** "sent": the Worker has it. "queued": kept on this phone, sent when back online. A refusal or a failure throws a FeedbackError. */
export type FeedbackSend = (body: FeedbackBody) => Promise<"sent" | "queued">;

type Words = typeof FeedbackText;

/** The facts the person is shown, in the order they are shown, as [label, value]. Exactly the fields of the context that is sent. */
export function contextRows(w: Words, c: FeedbackContext): [string, string][] {
  return [
    [w.rows.area, w.areas[c.area]],
    ...(c.route ? ([[w.rows.route, c.route]] as [string, string][]) : []),
    ...(c.page ? ([[w.rows.page, c.page]] as [string, string][]) : []),
    ...(c.item ? ([[w.rows.item, c.item]] as [string, string][]) : []),
    [w.rows.version, c.version],
    [w.rows.language, w.languages[c.lang]],
    [w.rows.role, w.roles[c.role]],
    [w.rows.device, w.devices[c.device]],
    [w.rows.browser, c.browser],
    [w.rows.width, w.widthValue(c.width)],
    [w.rows.connection, c.online ? w.connection.online : w.connection.offline],
    [w.rows.time, c.at],
  ];
}

export function FeedbackDialog({
  words,
  open,
  onClose,
  where,
  attachPage,
  send,
}: {
  words: Words;
  open: boolean;
  onClose: () => void;
  /** Where the person is. Without a route there is no page to attach and the choice is not offered. */
  where: Where;
  /** Whether "Include the page I'm on" starts on: yes from a menu on a page, no from the help page (the general option). */
  attachPage: boolean;
  send: FeedbackSend;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const ids = { title: useId(), text: useId(), expected: useId(), err: useId(), attach: useId(), sent: useId() };
  const [kind, setKind] = useState<FeedbackKind>("problem");
  const [text, setText] = useState("");
  const [expected, setExpected] = useState("");
  const [attach, setAttach] = useState(attachPage);
  const [error, setError] = useState<"text" | "limit" | "offline" | "failed" | null>(null);
  const [state, setState] = useState<"editing" | "sending" | "sent" | "queued">("editing");
  const [reportId, setReportId] = useState(newReportId);
  // The context is built once, as the form opens, so what is listed is what is sent. The page parts are dropped when the person leaves them off.
  const [opened, setOpened] = useState<{ at: Date; where: Where }>(() => ({ at: new Date(), where }));
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Which opening or submission the form is in now (roadmap Q.8). A send that ends is heard only if nothing has moved it on: an opening
  // (or closing) or a later submission changes this, so an earlier send's result cannot replace a form that is no longer its own. It does
  // not stop the earlier send: a report that was sent may well have arrived, and nothing here claims to take it back.
  const generation = useRef(0);

  // Each opening starts fresh: a new report id, empty fields, the context of that moment (`where` is read as the form opens).
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an opening starts it again
  useEffect(() => {
    generation.current++; // an opening or a closing: whatever was sent before belongs to the old one
    if (!open) return;
    setKind("problem");
    setText("");
    setExpected("");
    setAttach(attachPage);
    setError(null);
    setState("editing");
    setReportId(newReportId());
    setOpened({ at: new Date(), where });
  }, [open]);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      textRef.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  const context = useMemo(() => {
    const w = opened.where;
    const dropPage = !attach || !w.route;
    return gatherContext(dropPage ? { area: w.area, role: w.role, lang: w.lang } : w, opened.at);
  }, [opened, attach]);
  const rows = contextRows(words, context);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === "sending") return;
    if (!text.trim()) {
      setError("text");
      textRef.current?.focus();
      return;
    }
    setError(null);
    setState("sending");
    const mine = ++generation.current;
    try {
      const body: FeedbackBody = { id: reportId, kind, text: text.trim(), ...(kind === "problem" && expected.trim() ? { expected: expected.trim() } : {}), context };
      const result = await send(body);
      if (generation.current === mine) setState(result);
    } catch (err) {
      if (generation.current !== mine) return;
      setState("editing");
      setError(err instanceof FeedbackError ? err.reason : "failed");
    }
  };

  const done = state === "sent" || state === "queued";
  const field = "field w-full";
  return (
    <dialog
      ref={ref}
      aria-labelledby={ids.title}
      className="sheet"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !text.trim()) onClose();
      }}
    >
      {open && (
        <div className="flex max-h-[calc(92dvh-var(--kb-inset,0px))] flex-col pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-2">
            <h2 id={ids.title} className="min-w-0 pt-1.5 font-display text-xl leading-snug font-medium">
              {done ? words.sentTitleDone : words.title}
            </h2>
            <button type="button" onClick={onClose} className="btn btn-ghost -mr-2 size-11 shrink-0 rounded-full p-0" aria-label={words.close} title={words.close} {...iconOnly("close")}>
              <X size={18} aria-hidden />
            </button>
          </div>
          {done ? (
            <div className="grid gap-4 px-5 pt-1 pb-5">
              <p role="status" className="text-ink-2">
                {state === "queued" ? words.keptBody : words.sentBody}
              </p>
              <button type="button" className="btn btn-primary justify-self-start" onClick={onClose}>
                {words.close}
              </button>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
              <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto overscroll-contain px-5 pb-4">
                <p className="text-sm text-ink-2">{words.intro}</p>
                <fieldset className="grid gap-2">
                  <legend className="label mb-1">{words.kind}</legend>
                  {(["problem", "idea"] as const).map((k) => (
                    <label key={k} className="choice">
                      <input type="radio" name={`${ids.title}-kind`} value={k} checked={kind === k} onChange={() => setKind(k)} />
                      <span className="font-medium">{words.kinds[k]}</span>
                    </label>
                  ))}
                </fieldset>
                <div className="grid gap-1">
                  <label className="label" htmlFor={ids.text}>
                    {words.textLabel[kind]}
                  </label>
                  <p id={`${ids.text}-hint`} className="text-meta text-ink-3">
                    {words.textHint[kind]}
                  </p>
                  <textarea
                    ref={textRef}
                    id={ids.text}
                    className={field}
                    rows={4}
                    maxLength={FEEDBACK_TEXT_MAX}
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      if (error === "text") setError(null);
                    }}
                    aria-invalid={error === "text"}
                    aria-describedby={`${ids.text}-hint${error === "text" ? ` ${ids.err}` : ""}`}
                  />
                  {error === "text" && (
                    <p id={ids.err} role="alert" className="text-sm problem">
                      {words.textRequired}
                    </p>
                  )}
                </div>
                {kind === "problem" && (
                  <div className="grid gap-1">
                    <label className="label" htmlFor={ids.expected}>
                      {words.expectedLabel} <span className="font-normal text-ink-3">({words.optional})</span>
                    </label>
                    <textarea id={ids.expected} className={field} rows={2} maxLength={FEEDBACK_EXPECTED_MAX} value={expected} onChange={(e) => setExpected(e.target.value)} />
                  </div>
                )}
                {opened.where.route && (
                  <div className="grid gap-1">
                    <label className="choice" htmlFor={ids.attach}>
                      <input id={ids.attach} type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} aria-describedby={`${ids.attach}-hint`} />
                      <span className="font-medium">{words.includePage}</span>
                    </label>
                    <p id={`${ids.attach}-hint`} className="pl-8 text-meta text-ink-3">
                      {words.includePageHint}
                    </p>
                  </div>
                )}
                <section aria-labelledby={ids.sent} className="rounded-xl border border-line bg-sunken p-3.5">
                  <h3 id={ids.sent} className="text-sm font-semibold text-ink">
                    {words.sentTitle}
                  </h3>
                  <p className="mt-1 text-meta text-ink-3">{words.sentLead}</p>
                  <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="feedback-sent">
                    {rows.map(([k, v]) => (
                      <div key={k} className="col-span-2 grid grid-cols-subgrid">
                        <dt className="text-ink-3">{k}</dt>
                        <dd className="min-w-0 font-medium break-words text-ink">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
                {(error === "limit" || error === "offline" || error === "failed") && (
                  <p role="alert" className="text-sm problem">
                    {words[error]}
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
                <button type="button" className="btn btn-ghost" onClick={onClose}>
                  {words.cancel}
                </button>
                <button type="submit" className="btn btn-primary" disabled={state === "sending"}>
                  {state === "sending" ? words.sending : words.send}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </dialog>
  );
}
