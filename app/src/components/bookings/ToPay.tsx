/**
 * "Still to pay": bookings paid later (a hotel at check-in) and deposits' balances (src/shared/to-pay.ts), each with the
 * same row words as Prepare's "Before we go" (roadmap D.8): the status part ("€790 to pay", expected, not spent), when it
 * is due, who pays, and "Mark as paid". Travelers only: family members never get bookings, so these render nothing for them.
 *
 *   <ToPayList />                      // Spend
 *   <ToPayCard />                      // Home on a trip day: one row, "€1,786 still to pay · 4 bookings"
 */
import { ChevronRight, Wallet } from "lucide-react";
import { Link } from "react-router";
import { ItemState } from "@/components/ItemState";
import { t } from "@/i18n";
import { usePeople } from "@/lib/people";
import { dueWords, fmtDue, useToPay, type DueItem } from "@/lib/to-pay";
import { openPayDialog } from "./PayDueDialog";

/** "€1,786" (or "€1,520 + A$80" when the bookings are in more than one currency). */
export const totalDue = (list: readonly DueItem[]) => {
  const per = new Map<string, number>();
  for (const d of list) per.set(d.currency, (per.get(d.currency) ?? 0) + d.amount);
  return [...per].map(([cur, n]) => fmtDue(Math.round(n * 100) / 100, cur)).join(" + ");
};

export function ToPayList({ className }: { className?: string }) {
  const people = usePeople();
  const list = useToPay();
  if (!list.length || !people.isTraveler) return null;
  const m = t.money.toPay;
  // Any traveler may mark it paid, any day: whoever stood at the desk paid it.
  const canPay = !people.readOnly && people.online;
  return (
    <section id="to-pay" aria-labelledby="to-pay-h" className={className}>
      <h2 id="to-pay-h" className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-ink">
        {m.title} <span className="font-normal text-ink-3">· {totalDue(list)}</span>
      </h2>
      <p className="mb-2 text-xs text-ink-3">{m.hint}</p>
      <ul className="card divide-y divide-line overflow-hidden">
        {list.map((d) => (
          <li key={d.report.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
            <Link to={`/bookings?open=${encodeURIComponent(d.target_id)}`} className="min-w-0 flex-1 basis-48">
              <span className="block text-copy font-medium text-ink [overflow-wrap:anywhere] hover:underline">{d.title}</span>
              <span className="mt-0.5 block text-meta text-ink-3">
                <ItemState state="toPay" words={t.common.state.toPay(fmtDue(d.amount, d.currency))} className="align-[-2px]" /> · <span className="inline-block max-w-full">{dueWords(d)}</span> · {m.payer(d.payer)}
              </span>
            </Link>
            {canPay && (
              <button type="button" onClick={() => openPayDialog(d.report.id)} className="btn btn-secondary btn-sm ml-auto" aria-label={`${t.common.act.paid}: ${d.title}`}>
                {t.common.act.paid}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Home: what's left to pay on bookings, one tap to the list. Nothing when nothing is. */
export function ToPayCard() {
  const people = usePeople();
  const list = useToPay();
  if (!list.length || !people.isTraveler) return null;
  const m = t.money.toPay;
  const next = list[0];
  return (
    <Link to="/bookings?tab=booked" className="card press flex min-h-14 items-center gap-3 px-4 py-3 hover:border-line-strong">
      <Wallet size={18} className="shrink-0 text-highlight" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-copy font-medium text-ink">{m.summary(totalDue(list), list.length)}</span>
        <span className="block truncate text-meta text-ink-3">{m.next(next.title, dueWords(next))}</span>
      </span>
      <ChevronRight size={16} className="shrink-0 text-ink-3" aria-hidden />
    </Link>
  );
}
