/**
 * "Before we go": what is left for me to do, book and pay before the trip, one row each (roadmap D.8). Prepare shows all of
 * it; Home (while planning and in the final week) shows the first few and "See all (n)" to Prepare.
 *
 *   const left = useBeforeTrip();
 *   <BeforeTripList rows={left.rows} prep={prep} />                    // Prepare
 *   <BeforeTripList rows={left.rows} prep={prep} cap={5} />            // Home
 *
 * One row, the same wherever the item appears: what it is (the kind tile and the title), one line (the status part, the
 * one date to act on, what that date is for, who) and one action with one name: "Done" (a task's tick box), "I booked
 * this" (opens the booking form) or "Mark as paid" (records a payment; nothing is paid through the app). Every write goes
 * through the existing paths: the tick queue, the booking form, the paid dialog. On a phone the action sits under
 * the row's words so a long Spanish label never squeezes the date.
 */
import { useOnTheRoad } from "@/lib/on-the-road";
import { flushSync } from "react-dom";
import { useSwitch } from "@/lib/switches";
import clsx from "clsx";
import { Check, ChevronDown, ChevronRight, ClipboardCheck, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { t } from "@/i18n";
import type { PrepTask } from "@/shared/schema";
import type { LeftRow } from "@/lib/before-trip";
import { roadWords, rowWords, shortWords } from "@/lib/left-words";
import { usePeople } from "@/lib/people";
import { explainReadOnly } from "@/lib/read-only";
import { BookingReportDialog } from "@/components/BookingReportDialog";
import { bookingTile } from "@/components/bookings/BookingRows";
import { openPayDialog } from "@/components/bookings/PayDueDialog";
import { DotList } from "@/components/itemView";
import { IconTile } from "@/components/IconTile";
import { ItemState } from "@/components/ItemState";
import { TaskSheet } from "@/components/prepare/TaskSheet";
import { useTick } from "@/components/prepare/TaskRows";
import type { Prep } from "@/components/prepare/usePrep";

/** The row's line: the status part, then the date to act on, what it is for, and who. */
export function RowLine({ row }: { row: LeftRow }) {
  const clear = useSwitch("clear-pages");
  const road = useOnTheRoad();
  const w = road ? roadWords(row) : clear ? shortWords(rowWords(row)) : rowWords(row);
  return (
    <span className="mt-0.5 block text-meta leading-snug text-ink-3">
      <DotList
        parts={[
          <ItemState key="s" state={w.state} words={w.words} className="align-[-2px]" />,
          ...[w.when, w.forWhat, w.who].filter((x): x is string => !!x).map((x) => (
            // Kept on one line while it fits; wraps within itself only when it is wider than the row (large text, roadmap D.18).
            <span key={x} className="inline-block max-w-full">
              {x}
            </span>
          )),
        ]}
      />
    </span>
  );
}

function tileOf(row: LeftRow) {
  if (row.kind === "task") return { icon: ClipboardCheck, tone: "ink" as const };
  if (row.kind === "payment") return { icon: Wallet, tone: "gold" as const };
  return bookingTile(row.entry);
}

/**
 * The row's one action. A task's is its tick box, named "Done"; a booking's "I booked this"; a payment's "Mark as paid".
 * Exported so Bookings, Transport and Hotels give the same item the same button.
 */
export function RowAction({ row, onBook, onTick }: { row: LeftRow; onBook: (row: LeftRow) => void; onTick?: (task: PrepTask) => void }) {
  const people = usePeople();
  const a = t.common.act;
  const blocked = people.readOnly || !people.online;
  if (row.kind === "task")
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={false}
        aria-label={`${a.done}: ${row.title}`}
        onClick={() => (people.readOnly || !people.me ? explainReadOnly(people, t.prepare.signInBody) : row.task && onTick?.(row.task))}
        className="press btn btn-secondary btn-sm gap-2"
      >
        <span className="grid size-4 shrink-0 place-items-center rounded-md border-[1.5px] border-control-edge bg-card" aria-hidden />
        {a.done}
      </button>
    );
  if (row.kind === "payment")
    return (
      <button type="button" disabled={blocked} onClick={() => openPayDialog(row.id)} aria-label={`${a.paid}: ${row.title}`} className="btn btn-secondary btn-sm">
        <Wallet size={14} aria-hidden /> {a.paid}
      </button>
    );
  return (
    <button type="button" disabled={blocked} onClick={() => onBook(row)} aria-label={`${a.booked}: ${row.title}`} className="btn btn-secondary btn-sm">
      <Check size={14} aria-hidden /> {a.booked}
    </button>
  );
}

function Row({ row, onBook, onTick, onOpenTask, plain }: { row: LeftRow; onBook: (row: LeftRow) => void; onTick: (task: PrepTask) => void; onOpenTask?: (task: PrepTask) => void; plain?: boolean }) {
  const tile = tileOf(row);
  const body = (
    <>
      <span className="block text-copy leading-snug font-semibold text-ink [overflow-wrap:anywhere]">{row.title}</span>
      <RowLine row={row} />
    </>
  );
  const bodyClass = "group flex min-w-0 flex-1 basis-48 items-center gap-3 text-left";
  return (
    <li data-row={row.kind} className={clsx("@container flex flex-wrap items-center gap-x-3 gap-y-2 py-3", !plain && "px-4")}>
      {row.kind === "task" && onOpenTask && row.task ? (
        <button type="button" aria-haspopup="dialog" onClick={() => row.task && onOpenTask(row.task)} className={bodyClass}>
          <IconTile icon={tile.icon} tone={tile.tone} />
          <span className="min-w-0 flex-1">{body}</span>
          <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
        </button>
      ) : (
        <Link to={row.href} className={bodyClass}>
          <IconTile icon={tile.icon} tone={tile.tone} />
          <span className="min-w-0 flex-1">{body}</span>
          <ChevronRight size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-hover:translate-x-0.5" aria-hidden />
        </Link>
      )}
      {/* One action. On a phone it sits under the words, lined up with the title, so every row reads the same (D.4); in a row
          narrow for its text size (large text, D.18) it starts at the row's edge instead, so the button keeps its width. */}
      <span className="shrink-0 max-sm:basis-full max-sm:pl-[calc(40px+0.75rem)] max-sm:@max-[17rem]:pl-0 sm:ml-auto">
        <RowAction row={row} onBook={onBook} onTick={onTick} />
      </span>
    </li>
  );
}

export function BeforeTripList({ rows, prep, cap, more, unfold, className, label, plain }: { /** With `cap`: the rest opens here, under "See all (n)" (Prepare). */ unfold?: boolean; /** On the page itself, with no card round it (Home). */ plain?: boolean; rows: LeftRow[]; prep: Prep; /** Show at most this many (Home). */ cap?: number; /** Under a capped list: "See all (n)" to Prepare. */ more?: boolean; className?: string; label?: string }) {
  const [booking, setBooking] = useState<LeftRow | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const tick = useTick(prep);
  const [all, setAll] = useState(false);
  const shown = cap && !all ? rows.slice(0, cap) : rows;
  const task = taskId ? prep.tasks.find((x) => x.id === taskId) : undefined;
  return (
    <>
      <ul aria-label={label} className={clsx("divide-y divide-line", plain ? "plain-list" : "card overflow-hidden", className)}>
        {shown.map((r) => (
          <Row key={r.key} row={r} plain={plain} onBook={setBooking} onTick={(x) => tick(x, true)} onOpenTask={(x) => setTaskId(x.id)} />
        ))}
        {unfold && rows.length > shown.length && (
          <li>
            <button type="button" onClick={(e) => {
                // The button goes: focus moves to the first row it opened, not to the top of the page.
                const list = e.currentTarget.closest("ul");
                flushSync(() => setAll(true));
                list?.children[shown.length]?.querySelector<HTMLElement>("a, button")?.focus();
              }} className="flex min-h-12 w-full items-center justify-between gap-2 px-4 text-left text-sm font-semibold text-accent hover:bg-sunken">
              {t.prepare.seeAllLeft(rows.length)} <ChevronDown size={16} aria-hidden />
            </button>
          </li>
        )}
        {more && rows.length > shown.length && (
          <li>
            <Link to="/prepare" className={clsx("flex min-h-12 items-center justify-between gap-2 text-sm font-semibold text-accent", plain ? "underline-offset-4 hover:underline" : "px-4 hover:bg-sunken")}>
              {t.prepare.seeAllLeft(rows.length)} <ChevronRight size={16} aria-hidden />
            </Link>
          </li>
        )}
      </ul>
      {booking && <BookingReportDialog open onClose={() => setBooking(null)} targetId={booking.id} itemName={booking.title} />}
      {task && <TaskSheet task={task} prep={prep} open onClose={() => setTaskId(null)} onTick={(d) => tick(task, d)} />}
    </>
  );
}
