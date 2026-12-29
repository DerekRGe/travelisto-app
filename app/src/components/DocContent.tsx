import clsx from "clsx";
import { Check } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";
import { MdTaskCheck } from "./prepare/MdTask";
import { isNestedTask, isTaskDone, ownText } from "./prepare/usePrep";
import type { PrepTopic } from "@/shared/schema";
import { AvatarStack } from "./Avatar";
import { hashId as readHashId } from "@/shared/safe-decode";
import { scrollBehavior } from "@/lib/motion";

/**
 * Renders build-generated HTML (page.html, day.html, changeset.html,
 * trip.overviewHtml) with prose styles and:
 *  - internal links (href="/…") navigate client-side
 *  - tables wrapped in their own horizontal scroller
 *  - top-level `li[data-task-id]` become per-person checkboxes bound to
 *    /api/checklist, showing the other travelers' initials when they've ticked.
 *    Task items nested inside another task (an app list, a store list) are
 *    reference detail and render as plain bullets.
 *
 *   <DocContent html={page.html} />
 */
export function DocContent({ html, className, tasks = true, topic }: { html: string; className?: string; tasks?: boolean; /** A Prepare guide: its tick boxes are prep tasks (same state and row menu as the task lists) */ topic?: PrepTopic }) {
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [slots, setSlots] = useState<{ id: string; el: HTMLElement; repoDone: boolean; label: string }[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: html is read via the DOM (dangerouslySetInnerHTML), so new html means new task nodes to rescan
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    // Wrap tables so only the table scrolls sideways.
    root.querySelectorAll("table").forEach((table) => {
      if (table.parentElement?.classList.contains("table-scroll")) return;
      const w = document.createElement("div");
      w.className = "table-scroll";
      w.tabIndex = 0;
      table.replaceWith(w);
      w.append(table);
    });
    // Hydrate task list items.
    if (!tasks) return setSlots([]);
    const found: { id: string; el: HTMLElement; repoDone: boolean; label: string }[] = [];
    root.querySelectorAll<HTMLLIElement>("li[data-task-id]").forEach((li) => {
      if (isNestedTask(li)) {
        li.querySelector(":scope > input[type=checkbox]")?.remove();
        li.querySelector(":scope > .task-slot")?.remove();
        li.classList.remove("task-list-item");
        li.removeAttribute("data-task-id");
        const ul = li.parentElement;
        if (ul && !ul.querySelector(":scope > li.task-list-item")) ul.classList.remove("contains-task-list");
        return;
      }
      let slot = li.querySelector<HTMLElement>(":scope > .task-slot");
      const input = li.querySelector<HTMLInputElement>(":scope > input[type=checkbox]");
      const repoDone = input?.checked ?? slot?.dataset.repoDone === "1";
      if (!slot) {
        slot = document.createElement("span");
        slot.className = "task-slot";
        slot.dataset.repoDone = repoDone ? "1" : "0";
        if (input) input.replaceWith(slot);
        else li.prepend(slot);
      }
      found.push({ id: li.dataset.taskId!, el: slot, repoDone, label: ownText(li) });
    });
    setSlots(found);
  }, [html, tasks]);

  return (
    <>
      <div
        ref={ref}
        className={clsx("prose prose-trip", className)}
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest("a");
          if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || a.target === "_blank") return;
          const href = a.getAttribute("href");
          if (!href) return;
          if (href.startsWith("#")) {
            e.preventDefault();
            const id = readHashId(href);
            const target = id ? document.getElementById(id) : null;
            target?.scrollIntoView({ behavior: scrollBehavior() });
            history.replaceState(history.state, "", href);
            return;
          }
          if (href.startsWith("/") && !href.startsWith("//")) {
            e.preventDefault();
            navigate(href);
          }
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {slots.map((s) => createPortal(topic ? <MdTaskCheck id={s.id} repoDone={s.repoDone} label={s.label} topic={topic} host={s.el.closest("li")} /> : <TaskCheck id={s.id} repoDone={s.repoDone} label={s.label} />, s.el, s.id))}
    </>
  );
}

/**
 * One per-person checkbox. My tick wins; if I haven't ticked, the repo's
 * "- [x]" state is the default. Others who ticked show as initials.
 */
export function TaskCheck({ id, repoDone, label }: { id: string; repoDone?: boolean; label?: string }) {
  const people = usePeople();
  const checked = isTaskDone(people, id, repoDone);
  const others = people.ticksFor(id).filter((tick) => tick.done && !people.isMe(tick.user_id, tick.user));
  return (
    <span className="inline-flex items-center gap-1 not-prose">
      <button
        type="button"
        role="checkbox"
        aria-checked={checked}
        aria-label={label ? t.prepare.markDone(label) : undefined}
        aria-disabled={people.readOnly || undefined}
        onClick={() => (people.readOnly ? explainReadOnly(people, t.prepare.signInBody) : people.tick(id, !checked).catch(() => {}))}
        title={people.readOnly ? (people.me?.preview ? t.explore.docs.previewReadOnly : people.me?.archived ? t.explore.docs.archivedReadOnly : t.explore.docs.offlineReadOnly) : checked ? t.explore.docs.doneUndo : t.explore.docs.markDone}
        className={clsx(
          "press hit grid size-[1.2rem] place-items-center rounded-md border-[1.5px] transition-[background-color,border-color] duration-(--motion-fast)",
          checked ? "border-positive bg-positive text-on-accent" : clsx("border-control-edge bg-card", !people.readOnly && "hover:border-ink-3"),
        )}
      >
        {checked && <Check size={14} strokeWidth={3} />}
      </button>
      {others.length > 0 && <AvatarStack names={others.map((tick) => tick.user)} size={24} />}
    </span>
  );
}
