/**
 * Prep tasks as two-line rows: a tick box, the title, and one quiet line (topic · minutes · due · who).
 * Tapping the row opens the task sheet, with ‹ › through the same rows. Ticking shows an Undo toast.
 *
 *   <TaskRows tasks={open} prep={prep} showTopic />                // All tasks
 *   <TaskRows tasks={next3} prep={prep} leaveOnTick showTopic />   // the hub: a ticked row slides out
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { Check, ChevronRight } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { useReducedMotion } from "@/lib/reduce-motion";
import { useState } from "react";
import type { PrepTask } from "@/shared/schema";
import { t } from "@/i18n";
import { AvatarStack } from "@/components/Avatar";
import { daysBetween, fmtDate } from "@/lib/dates";
import { isFor, isOpen, isOverdue } from "@/lib/prep";
import { namesOf } from "@/shared/plan/people";
import { nameOfId } from "@/lib/roster";
import { explainReadOnly } from "@/lib/read-only";
import { toast } from "@/lib/toast";
import { TaskMenu } from "./TaskMenu";
import { TaskSheet } from "./TaskSheet";
import { topicLabel } from "./topics";
import type { Prep } from "./usePrep";

/** "Blair only", "Blair and Casey only", "one of us" (group), or nothing (everyone). */
export function whoLabel(task: PrepTask): string | undefined {
  if (task.who === "all") return undefined;
  if (task.who === "group") return t.prepare.forGroup;
  // The plan names the people by account id: their names come from the roster now (someone nobody knows is "someone", never an id).
  const names = namesOf(task.who, "who", nameOfId, t.common.someone);
  return t.prepare.forOnly(t.common.list(names));
}

/** "was due 14 Oct" / "by 24 Oct" / "opens 7 Nov". */
export function dueLabel(task: PrepTask, today: string): { text: string; late: boolean; days?: number } | undefined {
  if (!isOpen(task, today) && task.opens) return { text: t.prepare.opensOn(fmtDate(task.opens)), late: false };
  if (!task.due) return undefined;
  if (isOverdue(task, today)) return { text: t.prepare.overdueDays(daysBetween(task.due, today), fmtDate(task.due)), late: true, days: daysBetween(task.due, today) };
  return { text: t.prepare.dueBy(fmtDate(task.due)), late: false };
}

/** Tick or untick mine, with an Undo toast on tick. */
export function useTick(prep: Prep) {
  return (task: PrepTask, done: boolean) => {
    const people = prep.people;
    people.tick(task.id, done).catch(() => {});
    if (done)
      toast.success(t.prepare.ticked(task.title.length > 48 ? `${task.title.slice(0, 46)}…` : task.title), {
        label: t.prepare.undo,
        onClick: () => void people.tick(task.id, false).catch(() => {}),
      });
  };
}

/** A task as the prep state has it now (with my "No deadline"; one marked "Not needed" too), or undefined once it is gone. */
const findNow = (prep: Prep, id: string): PrepTask | undefined => prep.tasks.find((x) => x.id === id) ?? prep.skipped.find((x) => x.id === id) ?? prep.allTasks.find((x) => x.id === id);

export function TaskRows({
  tasks,
  prep,
  showTopic = false,
  leaveOnTick = false,
  everyone = false,
}: {
  tasks: PrepTask[];
  prep: Prep;
  showTopic?: boolean;
  /** Ticked rows slide out (the hub's next 3). */
  leaveOnTick?: boolean;
  /** Show everyone who's done it, me included (the Everyone tab). */
  everyone?: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const index = tasks.findIndex((x) => x.id === openId);
  // Keep the sheet's task while it's open, even if ticking moved it out of this list, but always as the tasks are now: one that is no
  // longer for me shows as someone else's (nothing to tick), and one that is gone closes the sheet. Never the copy from when it opened.
  const [held, setHeld] = useState<PrepTask | null>(null);
  const current = index >= 0 ? tasks[index] : held && findNow(prep, held.id);
  const tick = useTick(prep);
  const open = (task: PrepTask) => {
    setOpenId(task.id);
    setHeld(task);
  };
  return (
    <>
      <ul className="divide-y divide-line">
        <AnimatePresence initial={false}>
          {tasks.map((task) => (
            <Row key={task.id} task={task} prep={prep} showTopic={showTopic} everyone={everyone} leave={leaveOnTick} onOpen={() => open(task)} onTick={(d) => tick(task, d)} />
          ))}
        </AnimatePresence>
      </ul>
      {current && (
        <TaskSheet
          task={current}
          prep={prep}
          open={!!openId}
          onClose={() => setOpenId(null)}
          onTick={(d) => tick(current, d)}
          nav={
            index >= 0
              ? {
                  index,
                  total: tasks.length,
                  onPrev: index > 0 ? () => open(tasks[index - 1]) : undefined,
                  onNext: index < tasks.length - 1 ? () => open(tasks[index + 1]) : undefined,
                }
              : undefined
          }
        />
      )}
    </>
  );
}

function Row({
  task,
  prep,
  showTopic,
  everyone,
  leave,
  onOpen,
  onTick,
}: {
  task: PrepTask;
  prep: Prep;
  showTopic: boolean;
  everyone: boolean;
  leave: boolean;
  onOpen: () => void;
  onTick: (done: boolean) => void;
}) {
  const { me, today, people } = prep;
  const reduce = useReducedMotion();
  // A task for other travelers (the Everyone list): shown quietly, with nothing for me to tick. It reads done once they all have.
  const mine = !me || isFor(task, me);
  const done = mine ? prep.isDone(task) : prep.doneForAll(task);
  const readOnly = people.readOnly || !me;
  // Booked in the app: done for everyone, so there is nothing to tick and no one to list.
  const auto = prep.isBooked(task);
  // A booked task has no deadline left to show ("3 days overdue" beside "Booked" reads as a problem).
  // Once the trip has started a date that has gone is not said again.
  const road = useOnTheRoad();
  const dated = auto ? undefined : dueLabel(task, today);
  const due = road && dated?.late ? undefined : dated;
  const others = auto ? [] : prep.finishedBy(task).filter((u) => everyone || u !== me);
  const plan = prep.itemsOf(task);
  const bookedCount = plan.filter((x) => x.booked).length;
  const bookedLabel = auto ? t.prepare.booked : plan.length > 1 && bookedCount ? t.prepare.bookedOf(bookedCount, plan.length) : undefined;
  const who = whoLabel(task);
  const addedBy = prep.addedBy(task);
  const clear = useSwitch("clear-pages");
  const minutes = clear || !task.minutes ? undefined : t.prepare.minutes(task.minutes);
  const meta = [showTopic ? topicLabel(task.topic) : undefined, minutes, clear && task.who === "group" ? undefined : who, bookedLabel, addedBy && (addedBy === me ? t.prepare.addedByYou : t.prepare.addedBy(addedBy))]
    .filter(Boolean)
    .join(" · ");
  const late = mine && !!due?.late && !done && !prep.skippedForMe(task);
  return (
    <m.li
      layout={leave ? "position" : false}
      exit={leave ? (reduce ? { opacity: 0 } : { opacity: 0, height: 0 }) : undefined}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      className="flex min-h-14 items-start gap-3 overflow-hidden px-4 py-3"
    >
      {mine ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-disabled={readOnly || auto || undefined}
          onClick={() => (auto ? onOpen() : readOnly ? explainReadOnly(people, t.prepare.signInBody) : onTick(!done))}
          aria-label={t.prepare.markDone(task.title)}
          className={clsx(
            "press hit mt-0.5 grid size-[1.2rem] shrink-0 place-items-center rounded-md border-[1.5px] transition-[background-color,border-color] duration-(--motion-fast)",
            done ? "border-positive bg-positive text-on-accent" : clsx("border-control-edge bg-card", !readOnly && "hover:border-ink-3"),
          )}
        >
          {done && <Check size={14} strokeWidth={3} />}
        </button>
      ) : (
        // Not a control: the row's second line says who it is for ("Blair only"), and the sheet says the rest.
        <span aria-hidden className="mt-0.5 grid size-[1.2rem] shrink-0 place-items-center rounded-md border-[1.5px] border-dashed border-line-strong text-ink-3">
          {done && <Check size={14} strokeWidth={3} />}
        </span>
      )}
      <button type="button" onClick={onOpen} className="group flex min-w-0 flex-1 items-start gap-2 text-left">
        <span className="min-w-0 flex-1">
          <span className={clsx("block text-sm leading-snug [overflow-wrap:anywhere]", done ? "text-ink-3 line-through" : mine ? "text-ink" : "text-ink-2")}>{task.title}</span>
          <span className="mt-0.5 block text-xs text-ink-3 tabular-nums">
            {meta}
            {due && (
              <>
                {meta && " · "}
                <span className={clsx(late && "font-semibold text-ink")}>{clear && due.days ? t.common.state.late(due.days) : due.text}</span>
              </>
            )}
          </span>
        </span>
        {others.length > 0 && (
          <span className="mt-0.5 shrink-0" title={t.prepare.doneBy(t.common.list(others))}>
            <span className="sr-only">{t.prepare.doneBy(t.common.list(others))}</span>
            <AvatarStack names={others} size={24} />
          </span>
        )}
        <ChevronRight size={16} className="mt-0.5 shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
      </button>
      <span className="-my-1 -mr-2 shrink-0">
        <TaskMenu task={task} prep={prep} />
      </span>
    </m.li>
  );
}
