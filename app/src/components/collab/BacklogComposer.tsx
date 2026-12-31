import { HelpTip } from "@/components/ui/HelpTip";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { byRule, useGroupRules } from "@/lib/group-rules";
import { Send } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { t } from "@/i18n";
import type { BacklogType } from "@/shared/api";
import { AutoTextarea } from "@/components/AutoTextarea";
import { Disclosure } from "@/components/Disclosure";
import { tripSettings } from "@/shared/trip-settings";
import { ASSISTANT_DISPLAY_NAME, assistantRuns, noAssistant } from "@/lib/assistant";
import { useDraft } from "@/lib/drafts";
import { useItineraryCities } from "@/lib/items";
import { isImeComposing } from "@/lib/keys";
import { api } from "@/lib/people-api";
import { usePeople } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";
import { toast } from "@/lib/toast";
import { ItemPicker } from "./ItemPicker";
import { deriveTitle, detectType, IDEA_TEXT_MAX, IDEA_TITLE_MAX, ideaText, splitLink } from "./meta";
import { PreviewImage } from "./PreviewImage";

interface Preview { ok: boolean; title?: string; description?: string; image?: string; site?: string }

/** What the server read from a pasted link, once typing has paused. Quietly nothing when offline or unreadable. */
function useLinkPreview(url: string | undefined, enabled: boolean) {
  const [state, setState] = useState<{ url: string; preview: Preview | null; loading: boolean } | null>(null);
  useEffect(() => {
    if (!url || !enabled || !/^https:/i.test(url)) return setState(null);
    let live = true;
    setState({ url, preview: null, loading: true });
    const timer = setTimeout(() => {
      api<Preview>("POST", "/api/link-preview", { url })
        .then((p) => live && setState({ url, preview: p.ok ? p : null, loading: false }))
        .catch(() => live && setState({ url, preview: null, loading: false }));
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url, enabled]);
  return state && state.url === url ? state : null;
}

/**
 * "Drop an idea": one field (a link, a few words, or both) + Add. The kind is guessed from the link and
 * triage names it properly later; a pasted link shows what the page says as you paste. "Add details" reveals
 * city, date and linked item. A title comes from the preview or the link when nothing is typed, so nothing
 * blocks a quick add.
 *
 * `bare`: no card or heading (inside the Add sheet). `initialText`: pre-filled (the share page).
 */
export function BacklogComposer({ onAdded, bare, initialText, autoFocus, heading }: { onAdded?: () => void; bare?: boolean; initialText?: string; autoFocus?: boolean; heading?: string }) {
  const people = usePeople();
  const cities = useItineraryCities();
  const uid = useId();
  const detailsId = `${uid}-details`;
  const [text, setText] = useState("");
  const [city, setCity] = useState<string | undefined>();
  const [date, setDate] = useState("");
  const [target, setTarget] = useState<string | undefined>();
  const [errors, setErrors] = useState<{ text?: string; date?: string }>({});
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const draft = useDraft("composer", { text, city, date, target }, { dirty: !!(text.trim() || city || date || target) });
  const { load: loadDraft } = draft;

  useEffect(() => {
    if (initialText) return setText(initialText);
    const d = loadDraft();
    if (!d) return;
    setText(d.text);
    setCity(d.city);
    setDate(d.date);
    setTarget(d.target);
  }, [loadDraft, initialText]);
  useEffect(() => {
    if (autoFocus) textRef.current?.focus();
  }, [autoFocus]);

  const disabled = people.readOnly;
  const parsed = useMemo(() => splitLink(text), [text]);
  const detected = parsed.url ? detectType(parsed.url) : null;
  const type: BacklogType = detected ?? "idea";
  const pv = useLinkPreview(parsed.url, !disabled && people.online);
  const preview = pv?.preview ?? null;
  const c = t.collab.composer;
  const { proposal_rule: passRule } = useGroupRules();
  const clear = useSwitch("clear-pages");
  /** What happens to an idea once it is dropped. */
  const flow = noAssistant(people.state?.triage) ? t.byHand.flow : byRule(passRule, { majority: t.collab.flowMajority, "no-objection": t.collab.flow, everyone: t.collab.flowEveryone });
  const explain = () => explainReadOnly(people, c.paused);

  const reset = () => {
    setText("");
    setCity(undefined);
    setDate("");
    setTarget(undefined);
    setErrors({});
    draft.clear();
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    if (disabled) return explain();
    const { url, rest } = parsed;
    if (!url && !rest) {
      setErrors({ text: c.emptyError });
      textRef.current?.focus();
      return;
    }
    if (date && (date < tripSettings().dates.windowStart || date > tripSettings().dates.end)) {
      setErrors({ date: c.dateError });
      const d = document.getElementById(detailsId) as HTMLDetailsElement | null;
      if (d) d.open = true;
      setTimeout(() => dateRef.current?.focus(), 0);
      return;
    }
    setErrors({});
    const typed = rest ? ideaText(rest) : null;
    const title = typed?.title || preview?.title || deriveTitle(type, rest, people.me?.name, url);
    // Nothing typed and no page title yet (offline, or the preview failed): the Worker reads the page's title when it stores the idea.
    const titleDerived = !!url && !typed?.title && !preview?.title;
    setBusy(true);
    try {
      await people.addBacklog({
        type,
        title: title.slice(0, IDEA_TITLE_MAX),
        url,
        body: typed?.body,
        city,
        date: date || undefined,
        target_id: target,
        ...(titleDerived ? { title_derived: true } : {}),
        ...(preview ? { preview_title: preview.title, preview_description: preview.description, preview_image: preview.image, preview_site: preview.site } : {}),
      });
      const triage = people.state?.triage;
      const runs = assistantRuns(triage);
      toast.success(!triage ? c.addedOnly : runs === "woken" ? c.addedAuto : runs === "scheduled" ? c.addedScheduled(ASSISTANT_DISPLAY_NAME) : c.addedManual);
      reset();
      onAdded?.();
    } catch {
      /* friendly toast shown by usePeople */
    } finally {
      setBusy(false);
    }
  };

  const textErrId = `${uid}-text-err`;
  const countId = `${uid}-text-count`;
  // The field stops taking text at its limit without a word, so the count shows before that can surprise anyone.
  const nearLimit = text.length >= IDEA_TEXT_MAX * 0.8;
  const atLimit = text.length >= IDEA_TEXT_MAX;
  const dateErrId = `${uid}-date-err`;

  return (
    <form onSubmit={submit} noValidate className={clsx("grid grid-cols-[minmax(0,1fr)] gap-3", !bare && "card shadow-card p-4 sm:p-5")} aria-label={heading ?? c.title}>
      {!bare && (
        <div>
          <div className="flex items-center gap-1">
            <h2 className="font-display text-xl font-medium text-ink">{c.title}</h2>
            {clear && <HelpTip label={t.collab.flowTip}>{flow}</HelpTip>}
          </div>
          {!clear && <p className="mt-0.5 text-sm text-ink-3">{flow}</p>}
        </div>
      )}

      <div>
        <label className="sr-only" htmlFor={`${uid}-text`}>
          {c.placeholder}
        </label>
        <div className="flex items-end gap-2">
          <AutoTextarea
            wrapClassName="min-w-0 flex-1"
            id={`${uid}-text`}
            ref={textRef}
            rows={1}
            maxLength={IDEA_TEXT_MAX}
            className="field min-h-11 py-2.5"
            placeholder={c.placeholder}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (errors.text) setErrors((x) => ({ ...x, text: undefined }));
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
              e.preventDefault();
              if (!isImeComposing(e)) submit();
            }}
            autoCapitalize="sentences"
            aria-invalid={!!errors.text}
            aria-required
            aria-describedby={errors.text ? textErrId : nearLimit ? countId : undefined}
            readOnly={disabled}
            aria-disabled={disabled || undefined}
            onClick={disabled ? explain : undefined}
          />
          <button type="submit" disabled={busy} aria-disabled={disabled || undefined} className="btn btn-primary h-11 shrink-0 px-4">
            <Send size={16} aria-hidden /> {busy ? c.adding : t.common.add}
          </button>
        </div>
        {errors.text ? (
          <p id={textErrId} className="mt-1.5 text-xs problem">
            {errors.text}
          </p>
        ) : pv?.loading ? (
          <p className="mt-1.5 text-xs text-ink-3">{t.capture.preview.reading}</p>
        ) : (
          preview && (
            <div className="mt-1.5 flex items-start gap-2.5 text-xs text-ink-2 [overflow-wrap:anywhere]">
              <PreviewImage src={preview.image} className="size-14" />
              <p className="min-w-0 flex-1">
                <span className="text-ink-3">{t.capture.preview.from(preview.site ?? "")}</span>
                {preview.title && <span className="mt-0.5 line-clamp-2 block font-medium text-ink">{preview.title}</span>}
              </p>
            </div>
          )
        )}
        {nearLimit && (
          <p id={countId} role="status" className={clsx("mt-1.5 text-xs", atLimit ? "problem" : "text-ink-3")}>
            {atLimit ? c.atLimit(IDEA_TEXT_MAX) : c.count(text.length, IDEA_TEXT_MAX)}
          </p>
        )}
      </div>

      <Disclosure id={detailsId} title={<DetailsSummary city={cities.find((c) => c.slug === city)?.name_en} date={date} hasTarget={!!target} />} keepMounted>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 pb-1">
          {cities.length > 0 && (
            <div>
              <span className="label" id={`${uid}-city`}>
                {c.city}
              </span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={`${uid}-city`}>
                {cities.map((c) => {
                  const active = city === c.slug;
                  return (
                    <button
                      key={c.slug}
                      type="button"
                      aria-pressed={active}
                      onClick={() => (disabled ? explain() : setCity(active ? undefined : c.slug))}
                      aria-disabled={disabled || undefined}
                      className={clsx("chip press", active ? "border-ink bg-ink text-paper" : clsx("bg-paper text-ink-2", !disabled && "hover:border-ink-3"))}
                    >
                      {c.name_en}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="label" htmlFor={`${uid}-date`}>
              {c.day} <span className="font-normal">{c.dayRange}</span>
            </label>
            <input
              id={`${uid}-date`}
              ref={dateRef}
              type="date"
              className="field sm:w-56"
              min={tripSettings().dates.windowStart}
              max={tripSettings().dates.end}
              value={date}
              onChange={(e) => {
                if (disabled) return; // some browsers still open the picker on a read-only date field
                setDate(e.target.value);
                if (errors.date) setErrors((x) => ({ ...x, date: undefined }));
              }}
              aria-invalid={!!errors.date}
              aria-describedby={errors.date ? dateErrId : undefined}
              readOnly={disabled}
              aria-disabled={disabled || undefined}
              onClick={disabled ? explain : undefined}
            />
            {errors.date && (
              <p id={dateErrId} className="mt-1.5 text-xs problem">
                {errors.date}
              </p>
            )}
          </div>

          <div>
            <span className="label" id={`${uid}-item`}>
              {c.aboutPlan}
            </span>
            <ItemPicker value={target} onChange={setTarget} city={city} date={date || undefined} labelledBy={`${uid}-item`} />
          </div>
        </div>
      </Disclosure>

      {disabled && <p className="text-xs text-ink-3">{c.paused}</p>}
    </form>
  );
}

function DetailsSummary({ city, date, hasTarget }: { city?: string; date?: string; hasTarget: boolean }) {
  const c = t.collab.composer;
  const bits = [city, date && c.detailDay, hasTarget && c.detailItem].filter(Boolean);
  return (
    <>
      {c.addDetails}
      {bits.length > 0 && <span className="ml-1.5 font-normal text-ink-3">· {bits.join(", ")}</span>}
    </>
  );
}
