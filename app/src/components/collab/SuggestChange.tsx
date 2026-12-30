import clsx from "clsx";
import { byRule, useGroupRules } from "@/lib/group-rules";
import { MessageSquareDiff, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import { iconOnly } from "@/components/ui/iconOnly";
import type { BacklogItem } from "@/shared/api";
import { Avatar } from "@/components/Avatar";
import { AutoTextarea } from "@/components/AutoTextarea";
import { Dialog, DialogCancel, useDirtyForm } from "@/components/Dialog";
import { useDraft } from "@/lib/drafts";
import { noAssistant } from "@/lib/assistant";
import { usePeople } from "@/lib/people";
import { toast } from "@/lib/toast";
import { statusMeta } from "./meta";

/** What the change is about: shapes the quick picks. */
export type ChangeScope = "item" | "day" | "city" | "trip" | "add";


/** Target for change requests about the whole trip rather than one day or item (the itinerary overview page). */
export const TRIP_TARGET = "itinerary/overview";

/** Open change requests (not yet in the plan or turned down) about one item, day or city. */
export function useOpenChanges(targetId: string): BacklogItem[] {
  const people = usePeople();
  return (people.state?.backlog ?? []).filter(
    (b) => b.type === "change" && b.target_id === targetId && b.status !== "accepted" && b.status !== "done" && b.status !== "declined",
  );
}

/**
 * "Suggest a change" for something already in the plan (a chosen tour, a day, a
 * city). Files a `change` backlog item linked to it, which triage turns into a
 * proposal all three vote on (big ones, like dropping a city, wait for the trip owner).
 *
 *   <SuggestChangeButton targetId={exp.id} itemName={exp.name_en} city={exp.city} date={exp.date} />
 *   <SuggestChangeButton scope="day" targetId={day.date} itemName="Tue 10 Nov" date={day.date} />
 *   <SuggestChangeButton scope="trip" targetId={TRIP_TARGET} itemName="The itinerary" />
 *   <SuggestChangeButton scope="add" targetId={day.date} itemName="Tue 10 Nov" date={day.date} />   // "Add something" to a day
 * A bordered button by default so it stands out from the page; pass `quiet` for a ghost button.
 *
 * Its own words (2026-12-09): "Suggest" beside the change bubble on a phone, "Suggest a change" from 640px, so it never
 * crowds a row of buttons. `phoneIcon` (the itinerary's header) drops the short word too: the speech bubble alone on a phone. The whole phrase is always its accessible name and tooltip; `name` replaces that phrase where the
 * target needs saying ("Suggest a change to <city>"). `label` is for a different action that opens the same dialog ("Swap or
 * change", "Suggest adding it"): shown as it is at every width.
 */
export function SuggestChangeButton({
  className,
  label,
  name,
  quiet = false,
  phoneIcon = false,
  ...props
}: Omit<DialogProps, "open" | "onClose"> & { className?: string; label?: string; name?: string; quiet?: boolean; phoneIcon?: boolean }) {
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const c = t.collab.suggest;
  const adding = props.scope === "add";
  const own = !label && !adding;
  const full = name ?? c.button;
  return (
    <>
      <button
        type="button"
        disabled={people.readOnly}
        onClick={() => setOpen(true)}
        className={clsx("btn btn-sm", quiet ? "btn-ghost" : "btn-secondary", className)}
        aria-label={own ? full : undefined}
        title={own ? full : undefined}
        {...(own && phoneIcon ? iconOnly("suggest") : undefined)}
      >
        {adding ? <Plus size={14} aria-hidden className={quiet ? undefined : "text-accent"} /> : <MessageSquareDiff size={14} aria-hidden className={quiet ? undefined : "text-accent"} />}
        {own ? (
          <>
            {!phoneIcon && <span className="sm:hidden">{c.buttonShort}</span>}
            <span className="hidden sm:inline">{c.button}</span>
          </>
        ) : (
          (label ?? c.addButton)
        )}
      </button>
      {open && <SuggestChangeDialog open={open} onClose={() => setOpen(false)} {...props} />}
    </>
  );
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
  targetId: string;
  itemName: string;
  scope?: ChangeScope;
  city?: string;
  date?: string;
}

export function SuggestChangeDialog({ open, onClose, targetId, itemName, scope = "item", city, date }: DialogProps) {
  const people = usePeople();
  const uid = useId();
  const formId = `${uid}-form`;
  const errId = `${uid}-err`;
  const c = t.collab.suggest;
  const { proposal_rule: passRule } = useGroupRules();
  const byHand = noAssistant(people.state?.triage);
  /** The quick picks for this scope, then "Something else" (the last one). */
  const adding = scope === "add";
  const picks = [...c.picks[scope], c.somethingElse];
  const otherIndex = picks.length - 1;
  const [pick, setPick] = useState<number | null>(null);
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const whyRef = useRef<HTMLTextAreaElement>(null);
  const { dirty, markClean } = useDirtyForm([pick, why]);
  const draft = useDraft(`suggest:${scope}:${targetId}`, { pick, why }, { enabled: open, dirty });
  const { load: loadDraft } = draft;

  useEffect(() => {
    if (!open) return;
    setPick(null);
    setWhy("");
    setError(undefined);
    markClean();
    const d = loadDraft();
    if (d) {
      setPick(d.pick !== null && d.pick <= otherIndex ? d.pick : null);
      setWhy(d.why);
      toast(t.common.draftRestored);
    }
  }, [open, markClean, loadDraft, otherIndex]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    // Not only the disabled Send button: a submit that reaches here anyway (Enter in a field, permission lost while open).
    if (busy || people.readOnly) return;
    const text = why.trim();
    const other = pick === null || pick === otherIndex;
    if ((other || adding) && !text) {
      setError(adding ? c.sayWhatToAdd : pick !== null ? c.sayWhat : c.pickOrSay);
      whyRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const first = text.split("\n")[0].slice(0, 120);
      const title = adding
        ? c.titleAdd(itemName, other ? first : picks[pick])
        : other
          ? c.titleOther(itemName, first)
          : c.titlePick(picks[pick], itemName);
      await people.addBacklog({ type: "change", title: title.slice(0, 200), body: text || undefined, city, date, target_id: targetId });
      draft.clear();
      toast.success(byHand ? t.byHand.suggest.sent : c.sent);
      onClose();
    } catch {
      /* friendly toast shown by usePeople */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        draft.clear();
        onClose();
      }}
      dirty={dirty || draft.restored}
      title={adding ? c.addButton : c.button}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={formId} disabled={busy || people.readOnly} className="btn btn-primary">
            {busy ? c.sending : c.send}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        <span className="font-semibold text-ink">{itemName}</span>
        {byHand ? (adding ? t.byHand.suggest.addIntro : t.byHand.suggest.intro) : adding ? c.addIntro : byRule(passRule, { majority: c.introMajority, "no-objection": c.intro, everyone: c.introEveryone })}
      </p>
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        <div>
          <span className="label" id={`${uid}-pick`}>
            {adding ? c.whatToAdd : c.whatWouldChange}
          </span>
          <div role="group" aria-labelledby={`${uid}-pick`} className="flex flex-wrap gap-1.5">
            {picks.map((p, i) => {
              const active = pick === i;
              return (
                <button
                  key={p}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setPick(active ? null : i);
                    setError(undefined);
                  }}
                  className={clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-why`}>
            {adding ? c.addWhat : c.why} {!adding && pick !== null && pick !== otherIndex && <span className="font-normal">{c.optional}</span>}
          </label>
          <AutoTextarea
            id={`${uid}-why`}
            ref={whyRef}
            rows={3}
            maxLength={2000}
            className="field py-2.5"
            placeholder={
              adding ? c.placeholderAdd : scope === "city" || scope === "trip" ? c.placeholderPlace : c.placeholderItem
            }
            value={why}
            onChange={(e) => {
              setWhy(e.target.value);
              setError(undefined);
            }}
            aria-invalid={!!error}
            aria-required={adding || pick === null || pick === otherIndex}
            aria-describedby={error ? errId : undefined}
          />
          {error && (
            <p id={errId} className="mt-1.5 text-xs problem" role="alert">
              {error}
            </p>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** "Blair suggested: Skip it · Waiting for votes" lines for open change requests on one target. Nothing when there are none. */
export function OpenChanges({ targetId, className }: { targetId: string; className?: string }) {
  const open = useOpenChanges(targetId);
  if (!open.length) return null;
  return (
    <ul className={clsx("grid gap-1.5", className)} aria-label={t.collab.suggest.suggestedChanges}>
      {open.map((b) => {
        const st = statusMeta(b.status);
        return (
          <li key={b.id}>
            <Link to={`/backlog#${b.id}`} className="flex items-start gap-2 rounded-lg bg-highlight-soft px-3 py-2 text-sm text-ink-2 hover:text-ink">
              <Avatar name={b.created_by} size={18} className="mt-px shrink-0" decorative />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium text-ink">{t.collab.suggest.suggested(b.created_by)}</span>
                {b.title}
                {b.body && b.body !== b.title && <span className="text-ink-3"> · {b.body}</span>}
                <span className="font-medium" style={{ color: st.tone }}>
                  {" "}
                  · {st.label}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
