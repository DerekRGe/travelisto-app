/**
 * "Add what you paid" for today's stops: ones marked Went, or booked, with nothing recording their cost
 * (lib/today-paid.ts). One tap opens the amount-only sheet. Hiding one uses the same record as Spend's
 * "Did you pay for …?" (spend_prompt_dismissals), with Undo. Renders nothing when there's nothing to add.
 *   <TodayPaidPrompts date={today} />
 */
import { useMemo } from "react";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { buildIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { bookingPayments, itemTitle, type SpendRow } from "@/lib/spend";
import { todayPaid } from "@/lib/today-paid";
import { useRoster } from "@/lib/roster";
import { toast } from "@/lib/toast";
import { fmtDue, toPayList } from "@/lib/to-pay";
import { openPayDialog } from "@/components/bookings/PayDueDialog";
import { openSpendDialog } from "./PaidButton";

/** The stops of `date` someone probably paid for and nothing records yet (for the wrap-up too). */
export function useTodayPaid(date: string) {
  const people = usePeople();
  const { data } = useContent();
  const me = people.me ? { id: people.me.id, name: people.me.name } : undefined;
  const roster = useRoster();
  const state = people.state;
  return useMemo(() => {
    if (!me || !data || !state) return [];
    const index = buildIndex(data);
    const reports = state.bookings ?? [];
    const spends: SpendRow[] = [...people.expenses, ...bookingPayments([...reports, ...(state.closed_bookings ?? [])], index, roster, state.refunds)];
    return todayPaid({ date, me, content: data, index, spends, reports, outcomes: people.stopOutcomes, dismissals: people.spendDismissals, toPay: toPayList(reports, index) });
  }, [me, data, state, people.expenses, roster, people.stopOutcomes, people.spendDismissals, date]);
}

export function TodayPaidPrompts({ date }: { date: string }) {
  const people = usePeople();
  const list = useTodayPaid(date);
  if (!list.length) return null;
  const m = t.money.spend.today;
  return (
    <section aria-labelledby="today-paid-h" className="grid gap-2">
      <h2 id="today-paid-h" className="text-sm font-semibold text-ink">{m.title}</h2>
      <ul className="divide-y divide-line rounded-xl border border-line bg-card">
        {list.map(({ item, due }) =>
          due ? (
            // Still to pay on its booking: one tap, the amount filled in (lib/to-pay.ts).
            <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <span className="min-w-0 flex-[1_1_12rem] text-copy text-ink [overflow-wrap:anywhere]">
                {t.money.toPay.ask(itemTitle(item), "")}
                <span className="font-semibold tabular-nums text-highlight">{fmtDue(due.amount, due.currency)}</span>
              </span>
              <button type="button" className="btn btn-primary min-h-11" disabled={people.readOnly || !people.online} onClick={() => openPayDialog(due.report.id)}>
                {t.money.toPay.paid}
              </button>
            </li>
          ) : (
          <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
            <span className="min-w-0 flex-[1_1_12rem] text-copy text-ink [overflow-wrap:anywhere]">{m.ask(itemTitle(item))}</span>
            <button type="button" className="btn btn-primary min-h-11" onClick={() => openSpendDialog({ itemId: item.id, date })}>
              {m.add}
            </button>
            <button
              type="button"
              className="hit py-1 text-xs font-medium text-ink-2 underline"
              onClick={() =>
                void people
                  .setSpendDismissal(item.id, "skip")
                  .then(() => toast.success(t.money.spend.prompts.hidSkip, { label: t.common.undo, onClick: () => void people.setSpendDismissal(item.id, null).catch(() => {}) }))
                  .catch(() => {})
              }
            >
              {m.notNeeded}
            </button>
          </li>
          ),
        )}
      </ul>
    </section>
  );
}
