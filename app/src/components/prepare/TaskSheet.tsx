/**
 * One prep task: why it matters, how to do it (3–5 steps), who's done it, and Mark done.
 * Under Mark done, "Not needed" and "No deadline", each for Just me or Everyone (reversible, no vote).
 * A side panel on laptops and a bottom sheet on phones, with ‹ › through the list it came from.
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import clsx from "clsx";
import { ArrowRight, Ban, CalendarOff, Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { PrepOverrideScope, PrepOverrideState } from "@/shared/api";
import type { PrepTask } from "@/shared/schema";
import { t } from "@/i18n";
import { NAV } from "@/app/nav";
import { AvatarStack } from "@/components/Avatar";
import { Dialog } from "@/components/Dialog";
import { PlanLink } from "@/components/PlanLink";
import { SheetStepper, useSheetKeys, type SheetNav } from "@/components/ItemSheet";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { fmtDate } from "@/lib/dates";
import { isFor, isSkipped, topicSlug } from "@/lib/prep";
import { toast } from "@/lib/toast";
import { dueLabel, whoLabel } from "./TaskRows";
import { setOverrideWithUndo } from "./TaskMenu";
import { topicLabel } from "./topics";
import type { Prep } from "./usePrep";
import { WhoFor, whoForText } from "./WhoFor";

export function TaskSheet({
  task,
  prep,
  open,
  onClose,
  onTick,
  nav,
}: {
  task: PrepTask;
  prep: Prep;
  open: boolean;
  onClose: () => void;
  onTick: (done: boolean) => void;
  nav?: SheetNav;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { me, today, people, travelers } = prep;
  const done = prep.isDone(task);
  const who = whoLabel(task);
  const finished = prep.finishedBy(task);
  // Every plan item it names is booked: done for everyone, with nothing to tick or undo here.
  const auto = prep.isBooked(task);
  const plan = prep.itemsOf(task);
  // Nothing is due once it's booked.
  // Once the trip has started a date that has gone is not said again.
  const road = useOnTheRoad();
  const dated = auto ? undefined : dueLabel(task, today);
  const due = road && dated?.late ? undefined : dated;
  const groupSkip = prep.overrideOf(task).group?.state === "skip";
  // Whoever marked it "Not needed" for themselves isn't waited on.
  const skippedFor = groupSkip ? [] : travelers.filter((u) => isFor(task, u) && !finished.includes(u) && isSkipped(task, people.prepOverrides, u));
  const waiting = task.who === "group" && finished.length ? [] : travelers.filter((u) => prep.needs(task, u) && !finished.includes(u));
  const { pathname } = useLocation();
  // The topic's guide is the page this sheet was opened from: a link back to it would do nothing.
  const guide = topicSlug(task.topic);
  const showGuide = !!guide && pathname !== `/${guide}`;
  const addedBy = prep.addedBy(task);
  const canEdit = !!me && !people.readOnly;
  // For other travelers only: I see it, and who it is for, with nothing to tick or set aside.
  const mine = !me || isFor(task, me);
  useSheetKeys(open, nav, root);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stepping to another task starts it at the top
  useEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0 });
  }, [task.id]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      variant="side"
      toolbar={nav && <SheetStepper nav={nav} />}
      title={task.title}
      footer={
        auto ? (
          <p className="flex w-full items-center justify-center gap-1.5 text-sm text-ink-2">
            <Check size={16} strokeWidth={3} className="shrink-0 text-positive" aria-hidden /> {t.prepare.bookedNote}
          </p>
        ) : !mine ? (
          <p className="w-full text-center text-sm text-ink-2">{t.prepare.notYours(whoForText(task))}</p>
        ) : canEdit ? (
          <div className="grid w-full gap-1">
            <button type="button" onClick={() => onTick(!done)} className={clsx("btn w-full", done ? "btn-secondary" : "btn-primary")}>
              {done ? (
                <>
                  <Check size={16} strokeWidth={3} className="text-positive" /> {t.prepare.doneUndo}
                </>
              ) : (
                t.prepare.markDoneButton
              )}
            </button>
            <OverrideActions key={task.id} task={task} prep={prep} />
          </div>
        ) : undefined
      }
    >
      <div ref={root} key={task.id} className="flex flex-col gap-5 pb-2">
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-1.5 text-xs tabular-nums">
            {due && <span className={clsx("rounded-full px-2.5 py-1 font-semibold", due.late && !done && !prep.skippedForMe(task) ? "bg-accent-soft text-accent" : "bg-highlight-soft text-highlight")}>{due.text}</span>}
            {task.minutes && <span className="rounded-full bg-sunken px-2.5 py-1 text-ink-2">{t.prepare.minutes(task.minutes)}</span>}
            <span className="rounded-full bg-sunken px-2.5 py-1 text-ink-2">{topicLabel(task.topic)}</span>
            {who && <span className="rounded-full bg-sunken px-2.5 py-1 text-ink-2">{who}</span>}
          </div>
          <OverrideState task={task} prep={prep} />
          {addedBy && <p className="text-xs text-ink-3">{addedBy === me ? t.prepare.addedByYou : t.prepare.addedBy(addedBy)}</p>}
        </div>
        <section>
          <h3 className="subhead mb-1.5">{t.prepare.whoFor}</h3>
          <WhoFor key={task.id} task={task} prep={prep} />
        </section>
        {task.why && (
          <section>
            <h3 className="subhead mb-1">{t.prepare.why}</h3>
            <p className="text-copy leading-relaxed text-ink">{task.why}</p>
          </section>
        )}
        {plan.length > 0 && (
          <section>
            <h3 className="subhead mb-1.5">{t.prepare.inPlan}</h3>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {plan.map((x) => (
                <li key={x.id}>
                  <Link to={x.href} onClick={onClose} className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block leading-snug text-ink [overflow-wrap:anywhere]">{x.name}</span>
                      {x.when && <span className="block text-xs text-ink-3 tabular-nums">{x.when}</span>}
                    </span>
                    <span className={clsx("shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold", x.booked ? "bg-positive-soft text-positive" : "bg-highlight-soft text-highlight")}>{x.booked ? t.prepare.booked : t.prepare.toBook}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {task.steps.length > 0 && (
          <section>
            <h3 className="subhead mb-1.5">{t.prepare.how}</h3>
            <ol className="grid list-decimal gap-2 pl-5 text-copy leading-snug text-ink marker:text-ink-3">
              {task.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </section>
        )}
        <section>
          <h3 className="subhead mb-1.5">{t.prepare.who}</h3>
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            {finished.length ? (
              <>
                <AvatarStack names={finished} size={24} />
                <span>{t.common.list(finished)}</span>
              </>
            ) : (
              <span>{t.prepare.nobodyYet}</span>
            )}
            {waiting.length > 0 && finished.length > 0 && <span className="text-ink-3">· {t.prepare.stillToDo(t.common.list(waiting))}</span>}
            {skippedFor.length > 0 && <span className="text-ink-3">· {t.prepare.skippedBy(t.common.list(skippedFor))}</span>}
          </div>
          {task.who === "group" && <p className="mt-1 text-xs text-ink-3">{t.prepare.groupNote}</p>}
        </section>
        <div className="flex flex-wrap gap-2">
          {/* A page of the app, a trip document (opened in the reader) or another site (components/PlanLink.tsx). */}
          {task.link && <PlanLink href={task.link} onClick={onClose} label={NAV.flatMap((x) => x.items).find((x) => x.to === task.link)?.label ?? t.prepare.openLink} />}
          {showGuide && (
            <Link to={`/${guide}`} onClick={onClose} className="btn btn-ghost btn-sm">
              {t.prepare.fromGuide(topicLabel(task.topic))} <ArrowRight size={14} aria-hidden />
            </Link>
          )}
          {addedBy && canEdit && (addedBy === me || people.viewer?.admin) && <RemoveTask key={task.id} id={task.id} prep={prep} onRemoved={onClose} />}
        </div>
      </div>
    </Dialog>
  );
}

const stateLabel = (state: PrepOverrideState) => (state === "skip" ? t.prepare.skip : t.prepare.undated);

/** "Not needed for everyone · Blair · 13 Nov · Undo": one line for each override that counts for me. */
function OverrideState({ task, prep }: { task: PrepTask; prep: Prep }) {
  const { group, own } = prep.overrideOf(task);
  const canEdit = !!prep.me && !prep.people.readOnly;
  const rows = [group, own].filter((o) => !!o);
  if (!rows.length) return null;
  return (
    <div className="grid gap-1">
      {rows.map((o) => (
        <p key={o.scope} className="flex flex-wrap items-baseline gap-x-1.5 text-sm text-ink-2">
          <span className="font-semibold text-ink">{o.scope === "group" ? t.prepare.stateForEveryone(stateLabel(o.state)) : t.prepare.stateForYou(stateLabel(o.state))}</span>
          {o.scope === "group" && o.set_by && <span className="text-ink-3">· {o.set_by}</span>}
          <span className="text-ink-3 tabular-nums">· {fmtDate(o.set_at.slice(0, 10))}</span>
          {canEdit && (
            <>
              <span className="text-ink-3" aria-hidden>
                ·
              </span>
              <button
                type="button"
                className="hit text-ink underline underline-offset-2 hover:text-ink-2"
                onClick={() =>
                  void prep.people
                    .setPrepOverride(o.task_id, o.scope, null)
                    .then(() => toast.success(t.prepare.restored))
                    .catch(() => {})
                }
              >
                {t.prepare.undo}
              </button>
            </>
          )}
        </p>
      ))}
    </div>
  );
}

/**
 * Under Mark done: "Not needed" and "No deadline", each asking Just me / Everyone. The suggested scope
 * (the filled button) is Everyone for a group task and Just me otherwise.
 */
function OverrideActions({ task, prep }: { task: PrepTask; prep: Prep }) {
  const [asking, setAsking] = useState<PrepOverrideState | null>(null);
  const { group, own } = prep.overrideOf(task);
  const has = (state: PrepOverrideState) => group?.state === state || own?.state === state;
  // "No deadline" only means something while the task still has a due date for me.
  const shown = (["skip", "undated"] as const).filter((x) => !has(x) && (x === "skip" || !!task.due));
  if (!shown.length) return null;
  const preferred: PrepOverrideScope = task.who === "group" ? "group" : "me";
  const set = (state: PrepOverrideState, scope: PrepOverrideScope) => {
    setAsking(null);
    setOverrideWithUndo(prep, task, state, scope);
  };
  if (asking) {
    const scopes: PrepOverrideScope[] = preferred === "group" ? ["group", "me"] : ["me", "group"];
    const label = t.prepare.scopeFor(stateLabel(asking));
    return (
      <div role="group" aria-label={label} className="flex flex-wrap items-center justify-center gap-2 pt-1">
        <span className="text-sm text-ink-2">{label}</span>
        {scopes.map((scope) => (
          <button key={scope} type="button" onClick={() => set(asking, scope)} className={clsx("btn btn-sm", scope === preferred ? "btn-primary" : "btn-secondary")}>
            {scope === "group" ? t.prepare.everyone : t.prepare.justMe}
          </button>
        ))}
        <button type="button" onClick={() => setAsking(null)} className="btn btn-ghost btn-sm">
          {t.common.cancel}
        </button>
      </div>
    );
  }
  return (
    <div className={clsx("grid gap-2", shown.length > 1 && "grid-cols-2")}>
      {shown.map((state) => {
        const Icon = state === "skip" ? Ban : CalendarOff;
        return (
          <button key={state} type="button" onClick={() => setAsking(state)} className="btn btn-sm btn-tonal">
            <Icon size={15} aria-hidden /> {stateLabel(state)}
          </button>
        );
      })}
    </div>
  );
}

/** A task added in the app: whoever added it (or the trip owner) can remove it, after a Cancel / Remove check. */
function RemoveTask({ id, prep, onRemoved }: { id: string; prep: Prep; onRemoved: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const { triggerRef, keepRef } = useConfirmFocus(confirm);
  if (!confirm)
    return (
      <button ref={triggerRef} type="button" onClick={() => setConfirm(true)} className="btn btn-ghost btn-sm">
        {t.prepare.removeTask}
      </button>
    );
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-ink-2">{t.prepare.confirmRemove}</span>
      <button ref={keepRef} type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)}>
        {t.common.cancel}
      </button>
      <button
        type="button"
        className="btn btn-sm bg-accent text-on-accent"
        onClick={() => {
          setConfirm(false);
          onRemoved();
          prep.people
            .removePrepTask(id)
            .then(() => toast.success(t.prepare.taskRemoved))
            .catch(() => {});
        }}
      >
        {t.common.remove}
      </button>
    </span>
  );
}
