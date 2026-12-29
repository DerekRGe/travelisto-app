/**
 * Where the group stands on money, for screens other than Spend (Home after the trip). The same figures the Spend
 * page works out: booking payments and typed-in spends together, in the viewer's display currency, each at its own
 * date's rate, and the fewest payments that square everyone up (lib/spend settleUp).
 *
 *   const s = useSettleUp();       // travelers only; family get an empty answer
 *   s.mine                        // my balance: positive = I'm owed, negative = I owe
 *   s.transfers                   // every payment still to make; null when it cannot be worked out yet (s.unavailable)
 *   s.markPaid(tf)                // records it as paid back (Undo in the toast)
 */
import { useMemo } from "react";
import { useRoster } from "@/lib/roster";
import { planningRates } from "@/components/budget/model";
import { t } from "@/i18n";
import { useShownCurrency } from "@/lib/currency";
import { tripToday } from "@/lib/dates";
import { useItemIndex } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { labeller, rosterTokenList, tokenRows } from "@/lib/spend-people";
import { bookingPayments, fmtMoney, settleFigures, totalIn, type SpendRow, type Transfer } from "@/lib/spend";
import { toast } from "@/lib/toast";

/** The settle-up description as saved (English data, so every viewer can recognise it). */
export const paidBackEn = (from: string, to: string) => `${from} paid ${to} back`;

export function useSettleUp() {
  const people = usePeople();
  const asked = useShownCurrency();
  const index = useItemIndex();
  const latest = people.state?.fx_latest;
  const rates = useMemo(() => planningRates(latest), [latest]);
  const roster = useRoster();
  // People are compared by account id (roadmap 3.16): two members with one name are two. Names come back out only to show.
  const travelers = useMemo(() => rosterTokenList(roster), [roster]);
  const label = useMemo(() => labeller(roster), [roster]);
  const reports = people.state?.bookings;
  const closed = people.state?.closed_bookings;
  const refunds = people.state?.refunds;
  const list = useMemo<SpendRow[]>(() => {
    if (!people.isTraveler) return [];
    return tokenRows([...people.expenses, ...bookingPayments([...(reports ?? []), ...(closed ?? [])], index, roster, refunds)], roster);
  }, [people.isTraveler, people.expenses, reports, closed, refunds, index, roster]);
  // In the viewer's currency, or the trip's own when some entry has no rate for it on its day (Q.3, lib/spend settleFigures).
  const fig = useMemo(() => settleFigures(list, travelers, asked, rates), [list, travelers, asked, rates]);
  const { cur, bal, squareAt } = fig;
  // Unavailable (`null`): who owes whom cannot be worked out yet. Never shown as settled.
  const transfers = fig.transfers;
  const spent = useMemo(() => totalIn(list.filter((e) => e.kind === "expense"), cur, rates), [list, cur, rates]);
  const me = people.myId && travelers.includes(people.myId) ? people.myId : people.myName;
  const mine = me && bal ? (bal.get(me) ?? 0) : 0;
  const money = (v: number) => fmtMoney(v, cur, "cents");

  /** Recorded in the currency it is shown in, to the cent, like Spend's Mark as paid. */
  const markPaid = async (tf: Transfer) => {
    try {
      const { row } = await people.saveExpense({
        kind: "payment",
        paid_by: tf.from,
        amount: Math.round(tf.amount * 100) / 100,
        currency: cur,
        description: paidBackEn(label(tf.from), label(tf.to)),
        category: "other",
        date: tripToday(),
        split: [tf.to],
      });
      toast.success(t.money.spend.markedPaid, { label: t.common.undo, onClick: () => void people.deleteExpense(row.id).catch(() => {}) });
    } catch {
      /* the failure toast is shown by people */
    }
  };
  return {
    cur,
    me,
    transfers,
    /** who owes whom cannot be worked out yet (Q.3): never read as settled */
    unavailable: transfers === null,
    mine,
    square: !!bal && Math.abs(mine) < squareAt,
    spent,
    perPerson: travelers.length && spent !== null ? spent / travelers.length : 0,
    label,
    money,
    whole: (v: number) => fmtMoney(v, cur),
    markPaid,
    canMark: !!me && !people.readOnly,
    loaded: !!people.state,
  };
}
