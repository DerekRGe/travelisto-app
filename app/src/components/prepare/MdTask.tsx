/**
 * A markdown tick box in a Prepare guide (the packing list), drawn as the same task as everywhere else:
 * the same tick state (the box's id, or the CSV task that lists it as an alias), the same Undo toast, and the
 * same "Not needed" menu. Rendered by DocContent into the box's slot when the page gives it a topic.
 */
import clsx from "clsx";
import { Check } from "lucide-react";
import { useEffect, useMemo } from "react";
import { t } from "@/i18n";
import { AvatarStack } from "@/components/Avatar";
import { doneBy, isSkipped, isTaskDoneFor, mdTask } from "@/lib/prep";
import { explainReadOnly } from "@/lib/read-only";
import type { PrepTopic } from "@/shared/schema";
import { useTick } from "./TaskRows";
import { TaskMenu } from "./TaskMenu";
import { usePrep } from "./usePrep";

export function MdTaskCheck({ id, repoDone, label, topic, host }: { id: string; repoDone?: boolean; label: string; topic: PrepTopic; /** the list item, dimmed while the box is "Not needed" */ host?: HTMLElement | null }) {
  const prep = usePrep();
  const { people, me, travelers } = prep;
  const task = useMemo(() => mdTask(id, label, topic, prep.allTasks), [id, label, topic, prep.allTasks]);
  const tick = useTick(prep);
  const own = [task.id, ...task.aliases].some((x) => people.isTicked(x, me) !== undefined);
  // My tick (on the id or an older one) wins; with none, the markdown's own "- [x]".
  const done = (me ? isTaskDoneFor(task, people, me, travelers) : false) || (!own && !!repoDone);
  const skipped = isSkipped(task, people.prepOverrides, me);
  const others = doneBy(task, people, travelers).filter((u) => u !== me);
  const readOnly = people.readOnly || !me;
  useEffect(() => {
    host?.classList.toggle("opacity-50", skipped);
    return () => host?.classList.remove("opacity-50");
  }, [host, skipped]);
  return (
    <span className="inline-flex items-center gap-1 not-prose">
      <button
        type="button"
        role="checkbox"
        aria-checked={done}
        aria-label={t.prepare.markDone(label)}
        aria-disabled={readOnly || undefined}
        onClick={() => (readOnly ? explainReadOnly(people, t.prepare.signInBody) : tick(task, !done))}
        className={clsx(
          "press hit grid size-[1.2rem] place-items-center rounded-md border-[1.5px] transition-[background-color,border-color] duration-(--motion-fast)",
          done ? "border-positive bg-positive text-on-accent" : clsx("border-control-edge bg-card", !readOnly && "hover:border-ink-3"),
        )}
      >
        {done && <Check size={14} strokeWidth={3} />}
      </button>
      {others.length > 0 && <AvatarStack names={others} size={24} />}
      {skipped && <span className="text-xs text-ink-3">{t.prepare.notNeededHere}</span>}
      <TaskMenu task={task} prep={prep} />
    </span>
  );
}
