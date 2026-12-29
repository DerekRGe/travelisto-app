/**
 * "Add a task": a traveler adds a prep task in the app (D1 prep_custom). It shows at once, ticks like any
 * other task, and triage later copies the group's ones into data/prep-tasks.csv.
 *
 *   <AddTaskButton prep={prep} topic="money" />   // a topic page preselects its topic
 */
import clsx from "clsx";
import { Plus } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PREP_CUSTOM_TITLE_MAX } from "@/shared/api";
import type { PrepTopic } from "@/shared/schema";
import { t } from "@/i18n";
import { Dialog, DialogCancel, focusInvalid, useDirtyForm } from "@/components/Dialog";
import { tripSettings } from "@/shared/trip-settings";
import { TOPICS } from "@/lib/prep";
import { explainReadOnly } from "@/lib/read-only";
import { toast } from "@/lib/toast";
import { topicLabel } from "./topics";
import type { Prep } from "./usePrep";
import { pickable, TravelerBoxes } from "./WhoFor";
import { Chip } from "@/components/ui/Chip";

export function AddTaskButton({ prep, topic, className }: { prep: Prep; topic?: PrepTopic; className?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { people } = prep;
  if (!prep.me) return null;
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => (people.readOnly ? explainReadOnly(people, t.prepare.signInBody) : setOpen(true))}
        className={clsx("btn btn-secondary btn-sm", className)}
      >
        <Plus size={14} aria-hidden /> {t.prepare.addTask}
      </button>
      {open && <AddTaskDialog prep={prep} topic={topic} onClose={() => {
        setOpen(false);
        setTimeout(() => button.current?.focus(), 0);
      }} />}
    </>
  );
}

function AddTaskDialog({ prep, topic: initialTopic, onClose }: { prep: Prep; topic?: PrepTopic; onClose: () => void }) {
  const uid = useId();
  const formId = `${uid}-form`;
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState<PrepTopic>(initialTopic ?? "bookings");
  const [due, setDue] = useState("");
  const [who, setWho] = useState<"group" | "some" | "me">("group");
  /** The travelers ticked under "Only some travelers": me to start with. */
  const [named, setNamed] = useState<string[]>(prep.people.myId ? [prep.people.myId] : []);
  const [nobody, setNobody] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const { dirty } = useDirtyForm([title, topic, due, who, named.join("+")]);
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const text = title.trim();
    if (!text) {
      setError(true);
      focusInvalid(titleRef.current);
      return;
    }
    if (who === "some" && named.length === 0) {
      setNobody(true);
      return;
    }
    setBusy(true);
    try {
      // Named travelers are a group task that lists them (each ticks their own); "Just me" stays the creator's alone.
      await prep.people.addPrepTask({ topic, title: text, who: who === "me" ? "me" : "group", due: due || null, ...(who === "some" ? { audience_ids: named } : {}) });
      toast.success(t.prepare.taskAdded);
      onClose();
    } catch {
      // The usual toast says why.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      dirty={dirty}
      title={t.prepare.addTaskTitle}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={formId} disabled={busy} className="btn btn-primary">
            {busy ? t.common.saving : t.prepare.addTaskButton}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">{t.prepare.addTaskBody}</p>
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        <div>
          <label className="label" htmlFor={`${uid}-title`}>
            {t.prepare.taskTitle}
          </label>
          <input
            id={`${uid}-title`}
            ref={titleRef}
            className="field"
            maxLength={PREP_CUSTOM_TITLE_MAX}
            placeholder={t.prepare.taskTitlePlaceholder}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setError(false);
            }}
            aria-invalid={error}
            required
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor={`${uid}-topic`}>
              {t.prepare.taskTopic}
            </label>
            <select id={`${uid}-topic`} className="field" value={topic} onChange={(e) => setTopic(e.target.value as PrepTopic)}>
              {TOPICS.map((x) => (
                <option key={x.id} value={x.id}>
                  {topicLabel(x.id)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-due`}>
              {t.prepare.taskDue}
            </label>
            <input id={`${uid}-due`} type="date" className="field tabular-nums" min={prep.today} max={tripSettings().dates.end} value={due} onChange={(e) => setDue(e.target.value)} />
          </div>
        </div>
        <fieldset>
          <legend className="label">{t.prepare.whoFor}</legend>
          <div className="flex flex-wrap gap-1.5">
            {(["group", "some", "me"] as const).map((w) => (
              <Chip
                key={w}
                surface="paper"
                pressed={who === w}
                onClick={() => {
                  setWho(w);
                  setNobody(false);
                }}
              >
                {w === "group" ? t.prepare.whoGroup : w === "some" ? t.prepare.whoSome : t.prepare.whoMe}
              </Chip>
            ))}
          </div>
          {who === "me" && <p className="mt-1 text-xs text-ink-3">{t.prepare.whoMeNote}</p>}
          {who === "some" && (
            <div className="mt-2 grid gap-1">
              <TravelerBoxes
                ids={named}
                onChange={(ids) => {
                  setNamed(ids);
                  setNobody(false);
                }}
                people={pickable(prep.people.roster, prep.people.myId)}
                myId={prep.people.myId}
                label={t.prepare.whoSome}
                describedBy={nobody ? `${uid}-who-err` : `${uid}-who-help`}
              />
              <p id={`${uid}-who-help`} className="text-xs text-ink-3">
                {t.prepare.whoSomeHelp}
              </p>
              {nobody && (
                <p id={`${uid}-who-err`} role="alert" className="text-sm problem">
                  {t.prepare.whoNobody}
                </p>
              )}
            </div>
          )}
        </fieldset>
      </form>
    </Dialog>
  );
}
