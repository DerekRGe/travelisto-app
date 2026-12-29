/**
 * Confirmation numbers, one per ticket, each one tap to copy. A leg booked one person at a time
 * shows every person's own number (Blair's and Casey's), never just the newest.
 *
 *   <TicketCards tickets={ticketsFor(reports, forWhom)} today={today} />   // booking sheet
 *   <RefChips tickets={…} />                                               // leg card, day page
 */
import clsx from "clsx";
import { CalendarClock, ChevronDown, Copy, Pencil } from "lucide-react";
import { locale, t } from "@/i18n";
import { namesOfTokens } from "@/lib/roster";
import { AvatarStack } from "@/components/Avatar";
import { maskCards } from "@/components/collab/bookings";
import type { TicketGroup } from "@/lib/booked";
import type { BookingReport } from "@/shared/api";
import { relDays, timeAgo } from "@/lib/dates";
import { fmtCutoff } from "@/lib/deadline";
import { cancelDeadline } from "@/shared/deadline";
import { toast } from "@/lib/toast";
import { fmtDue } from "@/lib/to-pay";
import { stillToPay } from "@/shared/to-pay";

async function copyRef(ref: string) {
  try {
    await navigator.clipboard.writeText(ref);
    toast.success(t.money.bookings.refCopied);
  } catch {
    toast.error(t.collab.forward.copyFailed);
  }
}

/** "A$1,354.90"; an unknown currency code falls back to "1,354.9 XYZ". */
const fmtCost = (c: { amount: number; currency: string }) => {
  try {
    return c.amount.toLocaleString(locale(), { style: "currency", currency: c.currency, currencyDisplay: "code" });
  } catch {
    return `${c.amount.toLocaleString(locale())} ${c.currency}`.trim();
  }
};
const who = (g: TicketGroup) => (g.travelers.length ? t.transport.travelers(namesOfTokens(g.travelers)) : undefined);
const source = (p?: string) => (p ? (t.money.sources[p] ?? p) : undefined);

/** "Booked by Alex · 2 hours ago · Paid by Blair": who paid shows only when it wasn't who booked it. */
const bookedLine = (r: BookingReport) => {
  const b = t.money.bookings;
  const payer = r.paid_by?.trim();
  return `${b.bookedBy(r.user, timeAgo(r.created_at))}${payer && payer.toLowerCase() !== r.user.toLowerCase() ? ` · ${b.paidByLine(payer)}` : ""}`;
};

/** "Booked by Casey · 2 hours ago", one per report, each with Edit when you may change it. */
function ReportLines({ reports, onEdit, canEdit }: { reports: BookingReport[]; onEdit?: (r: BookingReport) => void; canEdit?: (r: BookingReport) => boolean }) {
  const b = t.money.bookings;
  const editable = (r: BookingReport) => !!onEdit && !r.id.startsWith("tmp-") && (canEdit?.(r) ?? true);
  if (!reports.some(editable)) return <p className="text-xs text-ink-3">{reports.map(bookedLine).join(" · ")}</p>;
  return (
    <ul className="grid gap-1">
      {reports.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-2 text-xs text-ink-3">
          <span className="min-w-0">{bookedLine(r)}</span>
          {editable(r) && (
            <button type="button" onClick={() => onEdit!(r)} aria-label={b.editReport(r.user)} className="btn btn-ghost btn-sm -my-1 shrink-0">
              <Pencil size={14} aria-hidden /> {b.edit}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function TicketCards({
  tickets,
  today,
  onEdit,
  canEdit,
}: {
  tickets: TicketGroup[];
  today: string;
  /** Open the report to correct or cancel it */
  onEdit?: (r: BookingReport) => void;
  canEdit?: (r: BookingReport) => boolean;
}) {
  const b = t.money.bookings;
  return (
    <ul className="grid gap-2.5">
      {tickets.map((g) => {
        // Still to pay (src/shared/to-pay.ts): expected, in highlight, never shown as paid. Nothing paid yet shows no paid amount.
        const due = stillToPay(g.reports)[0];
        const cost = due?.payLater ? "" : g.costs.map(fmtCost).join(" + ");
        const notes = g.reports.filter((r) => r.notes?.trim());
        const deadline = cancelDeadline(g.cancel, Date.now());
        return (
          <li key={g.key} className="rounded-2xl border border-line bg-card p-3.5">
            <p className="flex items-center gap-2 text-sm font-medium text-ink">
              <AvatarStack names={namesOfTokens(g.travelers)} size={24} />
              <span className="min-w-0">{who(g)}</span>
            </p>
            {g.ref ? (
              <button
                type="button"
                onClick={() => copyRef(g.ref!)}
                aria-label={`${b.copyRef}: ${g.ref}`}
                className="press mt-2.5 flex min-h-12 w-full items-center justify-between gap-3 rounded-xl bg-sunken px-3.5 text-left hover:bg-line"
              >
                <span className="font-mono text-xl font-semibold tracking-[0.12em] text-ink [overflow-wrap:anywhere]">{g.ref}</span>
                <Copy size={16} className="shrink-0 text-ink-3" aria-hidden />
              </button>
            ) : (
              <p className="mt-2 text-sm text-ink-3">{b.noRef}</p>
            )}
            {(g.provider || cost || due) && (
              <p className="mt-2 text-meta text-ink-2">
                {source(g.provider)}
                {g.provider && cost && " · "}
                {cost && <span className="tabular-nums">{cost}{g.reports.some((r) => r.is_deposit) ? ` ${b.depositPaid}` : ""}</span>}
                {due && (
                  <>
                    {(g.provider || cost) && " · "}
                    <span className="font-medium tabular-nums text-highlight">{due.payLater ? t.money.toPay.expected(fmtDue(due.amount, due.currency)) : t.money.toPay.balance(fmtDue(due.amount, due.currency))}</span>
                  </>
                )}
              </p>
            )}
            {deadline && (
              <p className={clsx("mt-1.5 flex items-center gap-1.5 text-meta font-medium", deadline.open ? "text-highlight" : "text-ink-3")}>
                <CalendarClock size={14} className="shrink-0" aria-hidden />
                {deadline.open ? b.freeUntil(fmtCutoff(deadline), relDays(deadline.tripDate, today)) : b.cancelPassed(fmtCutoff(deadline))}
              </p>
            )}
            {notes.length > 0 || g.cancelPolicy ? (
              <details className="group mt-2">
                <summary className="hit inline-flex cursor-pointer list-none items-center gap-1 text-meta font-medium text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
                  {b.details}
                  <ChevronDown size={14} className="transition-transform duration-(--motion-fast) group-open:rotate-180" aria-hidden />
                </summary>
                <div className="mt-2 grid gap-2.5 text-meta leading-relaxed text-ink-2 [overflow-wrap:anywhere]">
                  {g.cancelPolicy && (
                    <p>
                      <span className="font-medium text-ink">{b.cancellation}: </span>
                      {g.cancelPolicy}
                    </p>
                  )}
                  {notes.map((r) => (
                    <p key={r.id}>{maskCards(r.notes!)}</p>
                  ))}
                  <ReportLines reports={g.reports} onEdit={onEdit} canEdit={canEdit} />
                </div>
              </details>
            ) : (
              <div className="mt-2">
                <ReportLines reports={g.reports} onEdit={onEdit} canEdit={canEdit} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Compact: "Blair  EV7LZV ⧉" per ticket, wrapping on phones. */
export function RefChips({ tickets, className }: { tickets: TicketGroup[]; className?: string }) {
  const withRef = tickets.filter((g) => g.ref);
  if (!withRef.length) return null;
  const solo = withRef.length === 1;
  return (
    <ul className={clsx("flex flex-wrap gap-2", className)}>
      {withRef.map((g) => (
        <li key={g.key}>
          <button
            type="button"
            onClick={() => copyRef(g.ref!)}
            aria-label={`${t.money.bookings.copyRef}: ${g.ref}${who(g) ? ` (${who(g)})` : ""}`}
            className="press inline-flex min-h-9 items-center gap-2 rounded-lg bg-sunken px-2.5 text-sm hover:bg-line"
          >
            {!solo && <AvatarStack names={namesOfTokens(g.travelers)} size={18} />}
            <span className="font-mono font-semibold tracking-wider text-ink">{g.ref}</span>
            <Copy size={14} className="text-ink-3" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
