/**
 * The row menu on a prep task (a "⋯" beside the tick): "Not needed" and "No deadline" without opening the
 * sheet. A one-line "for me / for everyone" question follows only when the task is for more than one of us.
 * Every change shows a toast with Undo, and "Put back on the list" undoes it later.
 *
 *   <TaskMenu task={task} prep={prep} />
 */
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import type { PrepOverrideScope, PrepOverrideState } from "@/shared/api";
import type { PrepTask } from "@/shared/schema";
import { t } from "@/i18n";
import { RowMenu } from "@/components/ui/RowMenu";
import { isFor } from "@/lib/prep";
import { toast } from "@/lib/toast";
import type { Prep } from "./usePrep";

export const overrideLabel = (state: PrepOverrideState) => (state === "skip" ? t.prepare.skip : t.prepare.undated);
const shortTitle = (title: string) => (title.length > 48 ? `${title.slice(0, 46)}…` : title);

/** Set "Not needed" / "No deadline" for me or everyone, with an Undo toast (the sheet and the row menu share it). */
export function setOverrideWithUndo(prep: Prep, task: Pick<PrepTask, "id" | "title">, state: PrepOverrideState, scope: PrepOverrideScope) {
  const title = shortTitle(task.title);
  void prep.people
    .setPrepOverride(task.id, scope, state)
    .then(() =>
      toast.success(state === "skip" ? t.prepare.skipped(title) : t.prepare.undatedDone(title), {
        label: t.prepare.undo,
        onClick: () => void prep.people.setPrepOverride(task.id, scope, null).catch(() => {}),
      }),
    )
    .catch(() => {});
}

export function TaskMenu({ task, prep }: { task: PrepTask; prep: Prep }) {
  const [asking, setAsking] = useState<PrepOverrideState | null>(null);
  const { me, people, travelers } = prep;
  // A task for other people is not mine to mark "Not needed" or "No deadline".
  if (!me || people.readOnly || !isFor(task, me)) return null;
  const { group, own } = prep.overrideOf(task);
  const has = (state: PrepOverrideState) => group?.state === state || own?.state === state;
  // "No deadline" only means something while the task still has a due date for me.
  const states = (["skip", "undated"] as const).filter((x) => !has(x) && (x === "skip" || !!task.due));
  const active = [group, own].filter((o) => !!o);
  // The question only matters when more than one of us has this task.
  const shared = travelers.filter((u) => isFor(task, u)).length > 1;
  const preferred: PrepOverrideScope = task.who === "group" ? "group" : "me";
  if (!states.length && !active.length) return null;

  const choose = (state: PrepOverrideState) => {
    if (shared) setAsking(state);
    else setOverrideWithUndo(prep, task, state, "me");
  };
  const items = asking
    ? (preferred === "group" ? (["group", "me"] as const) : (["me", "group"] as const)).map((scope) => ({
        id: scope,
        label: scope === "group" ? t.prepare.everyone : t.prepare.justMe,
        strong: scope === preferred,
        onSelect: () => {
          setOverrideWithUndo(prep, task, asking, scope);
          setAsking(null);
        },
      }))
    : [
        ...states.map((state) => ({ id: state, label: overrideLabel(state), keepOpen: shared, onSelect: () => choose(state) })),
        ...active.map((o) => ({
          id: `back-${o.scope}`,
          label: active.length > 1 ? `${t.prepare.putBack} (${o.scope === "group" ? t.prepare.everyone : t.prepare.justMe})` : t.prepare.putBack,
          onSelect: () => void people.setPrepOverride(o.task_id, o.scope, null).then(() => toast.success(t.prepare.restored)).catch(() => {}),
        })),
      ];
  return (
    <RowMenu
      key={asking ?? "menu"}
      label={t.prepare.rowMenu(task.title)}
      heading={asking ? t.prepare.scopeFor(overrideLabel(asking)) : undefined}
      trigger={<MoreHorizontal size={18} aria-hidden />}
      items={items}
      defaultOpen={!!asking}
    />
  );
}
