/**
 * Who a prep task is for: everyone on the trip, or named travelers only. The same question, words and controls as a trip document's
 * "Who it's for" (components/documents/DocumentForm.tsx): two choices, then a tick box per traveler.
 *
 *   <WhoFor task={task} prep={prep} />                      // the task sheet: who it is for, and the way to change it
 *   <TravelerBoxes ids={ids} onChange={setIds} people={…} />  // the tick boxes alone (Add a task)
 *
 * Who may change it is who may already change that kind of task: a task added in the app, whoever added it or an owner (as for
 * removing it); a task of the plan, any traveler, in the plan's edit form (it is the row's `who`, published with the plan).
 * A person who has left the trip stays listed on a task that names them, so saving never drops them silently.
 */
import { Pencil } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import type { PrepTask } from "@/shared/schema";
import { t } from "@/i18n";
import { EditPlanLink } from "@/components/planedit/EditPlanLink";
import { editHref } from "@/lib/plan-links";
import { audienceOf } from "@/lib/prep";
import { nameOfId } from "@/lib/roster";
import { toast } from "@/lib/toast";
import type { Prep } from "./usePrep";

export interface Pickable {
  id: string;
  name: string;
}

/** The travelers to offer: me first, then the others, then anyone already named who is no longer on the trip. */
export function pickable(roster: readonly { id: string | null; name: string }[], myId: string | null | undefined, named: readonly string[] = []): Pickable[] {
  const on = roster.filter((p): p is Pickable => !!p.id);
  const gone = named.filter((id) => !on.some((p) => p.id === id)).map((id) => ({ id, name: nameOfId(id) ?? t.common.someone }));
  return [...on.filter((p) => p.id === myId), ...on.filter((p) => p.id !== myId), ...gone];
}

/** One tick box per traveler. The caller gives the group its name (a fieldset's legend, or `label`). */
export function TravelerBoxes({ ids, onChange, people, myId, label, describedBy }: { ids: readonly string[]; onChange: (ids: string[]) => void; people: readonly Pickable[]; myId?: string | null; label: string; describedBy?: string }) {
  return (
    <div role="group" aria-label={label} aria-describedby={describedBy} className="grid gap-1">
      {people.map((p) => (
        <label key={p.id} className="flex min-h-11 items-center gap-3 text-copy text-ink">
          <input type="checkbox" checked={ids.includes(p.id)} onChange={(e) => onChange(e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id))} />
          {p.id === myId ? t.prepare.you(p.name) : p.name}
        </label>
      ))}
    </div>
  );
}

/** The names a task is for, in words: "Everyone on the trip", or "Blair and Casey". */
export function whoForText(task: Pick<PrepTask, "who">): string {
  const ids = audienceOf(task);
  return ids ? t.common.list(ids.map((id) => nameOfId(id) ?? (id.startsWith("ghost:") ? id.slice(6) : t.common.someone))) : t.prepare.whoAll;
}

/**
 * Whether I may change who task `id` is for, as the people layer has it now: a task added in the app, for the group, that I added or I own
 * the trip. "Just me" tasks are nobody else's to see, so they have nothing to choose. Whoever added it is their account id only, as
 * the server checks it: never the name (someone else can have my name), so a row with no id offers no Change.
 */
export function mayChangeWho(prep: Pick<Prep, "me" | "people">, id: string): boolean {
  const { people, me } = prep;
  const custom = people.prepCustom.find((c) => c.id === id);
  const mine = !!people.myId && custom?.created_by_id === people.myId;
  return !!me && !people.readOnly && !!custom && custom.who === "group" && (mine || !!people.viewer?.admin);
}

export function WhoFor({ task, prep }: { task: PrepTask; prep: Prep }) {
  const { people } = prep;
  const [editing, setEditing] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  const custom = people.prepCustom.find((c) => c.id === task.id);
  const mayChange = mayChangeWho(prep, task.id);
  const close = () => {
    setEditing(false);
    setTimeout(() => change.current?.focus(), 0);
  };
  // Asked again while the form is open: a change of owner, of who added it, or to read-only closes it with nothing sent.
  if (editing && custom && mayChange) return <WhoForForm id={custom.id} named={custom.audience_ids ?? []} prep={prep} onDone={close} />;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
      <span>{whoForText(task)}</span>
      {mayChange && (
        <button ref={change} type="button" onClick={() => setEditing(mayChangeWho(prep, task.id))} className="btn btn-secondary btn-sm">
          <Pencil size={14} aria-hidden /> {t.prepare.whoChange}{" "}
          <span className="sr-only">{t.prepare.whoFor}</span>
        </button>
      )}
      {!custom && prep.isPlanTask(task) && <EditPlanLink to={editHref("prep-tasks", task.id)} name={task.title} />}
    </div>
  );
}

function WhoForForm({ id, named, prep, onDone }: { id: string; named: readonly string[]; prep: Prep; onDone: () => void }) {
  const uid = useId();
  const { people } = prep;
  const [some, setSome] = useState(named.length > 0);
  const [ids, setIds] = useState<string[]>(named.length ? [...named] : people.myId ? [people.myId] : []);
  const [showError, setShowError] = useState(false);
  const [saving, setSaving] = useState(false);
  const someRef = useRef<HTMLInputElement>(null);
  const error = showError && some && ids.length === 0;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (some && ids.length === 0) {
      setShowError(true);
      someRef.current?.focus();
      return;
    }
    // Asked again as it is sent, from the people layer as it is now.
    if (!mayChangeWho(prep, id)) return onDone();
    // The form stays open until it is saved: a refused save keeps the choice on screen to try again.
    setSaving(true);
    try {
      await people.setPrepAudience(id, some ? ids : null);
    } catch {
      setSaving(false);
      return; // the people layer has said why
    }
    toast.success(t.prepare.whoSaved);
    onDone();
  };
  return (
    <form onSubmit={submit} noValidate>
      <fieldset className="grid gap-2">
        <legend className="sr-only">{t.prepare.whoFor}</legend>
        <label className="choice">
          <input type="radio" name={`${uid}-who`} checked={!some} onChange={() => setSome(false)} />
          <span className="font-medium">{t.prepare.whoAll}</span>
        </label>
        <label className="choice">
          <input ref={someRef} type="radio" name={`${uid}-who`} checked={some} onChange={() => setSome(true)} aria-invalid={error} aria-describedby={error ? `${uid}-err` : undefined} />
          <span className="font-medium">{t.prepare.whoSome}</span>
        </label>
        {some && (
          <div className="grid gap-1 pl-4">
            <TravelerBoxes ids={ids} onChange={setIds} people={pickable(people.roster, people.myId, named)} myId={people.myId} label={t.prepare.whoSome} describedBy={`${uid}-help`} />
            <p id={`${uid}-help`} className="text-meta text-ink-2">
              {t.prepare.whoSomeHelp}
            </p>
            {error && (
              <p id={`${uid}-err`} className="text-sm problem">
                {t.prepare.whoNobody}
              </p>
            )}
          </div>
        )}
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className="btn btn-primary btn-sm">
          {t.common.save}
        </button>
        <button type="button" onClick={onDone} className="btn btn-ghost btn-sm">
          {t.common.cancel}
        </button>
      </div>
    </form>
  );
}
