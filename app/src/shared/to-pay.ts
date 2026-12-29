/**
 * Money still to pay on bookings: a hotel paid at check-in, or the balance after a deposit.
 *
 *   isPayLater(report)          // nothing paid yet, full price known: "€790 expected, pay at check-in"
 *   stillToPay(activeReports)   // [{ report, amount: 790, currency: "local currency", paid: 0, payLater: true, payer: "Alex" }]
 *
 * It is the existing deposit model, with nothing paid: `is_deposit` + `cost` 0 + `total_cost` (the expected
 * price, in `currency`). `paid_by` on such a report is who is expected to pay. A deposit with a known total
 * leaves `total_cost - cost` to pay. So no amount here is ever money spent: `cost` stays what was paid
 * (src/shared/payments.ts skips nothing-paid reports in Spend, refunds and settle up).
 *
 * Per ticket (provider + confirmation number, src/shared/payments.ts ticketKey), among active real reports:
 *   - the full price is the largest known `total_cost` of its deposit reports;
 *   - what's left is that price less the deposits paid on the ticket in the same currency;
 *   - a payment that isn't a deposit on the same ticket is the balance paid: nothing is left, whatever its
 *     amount (the card surcharge or a discount doesn't leave a few dollars "to pay" for ever).
 * Confirming a pay-later report turns it into that payment in place (worker/bookings.ts POST /bookings/:id/paid);
 * a deposit's balance is a new payment on the same ticket.
 * When it falls due: the report's `due_on` (a card charged before the stay), else the item's date (a hotel's
 * check-in), which callers look up (src/lib/to-pay.ts, worker/notify-triggers.ts).
 */
import type { BookingReport } from "./api";
import { payerIdOf, payerOf, ticketKey } from "./payments";

const round2 = (n: number) => Math.round(n * 100) / 100;
const isReal = (r: BookingReport) => (r.status ?? "active") === "active" && !!(r.provider?.trim() || r.confirmation_ref?.trim());

/** Nothing paid yet, the full price known: paid on arrival (or on the day). */
export const isPayLater = (r: Pick<BookingReport, "is_deposit" | "cost" | "total_cost">): boolean => !!r.is_deposit && (r.cost ?? 0) === 0 && (r.total_cost ?? 0) > 0;

export interface ToPay {
  /** The report with the full price: the one a confirmation pays (pay later) or follows (a deposit's balance). */
  report: BookingReport;
  target_id: string;
  /** Still to pay, in `currency`. */
  amount: number;
  currency: string;
  /** Paid so far towards it (deposits), in `currency`. */
  paid: number;
  /** Nothing paid yet (a hotel paid at check-in), rather than a deposit's balance. */
  payLater: boolean;
  /** Who is expected to pay: the report's `paid_by`, else whoever reported it. */
  payer: string;
  /** That payer's account id (payerIdOf): compare this with isMe(id, name); the name is for showing. Absent on a legacy row. */
  payer_id?: string;
  /** When it falls due, when it isn't the item's own day (the report's `due_on`). */
  due_on?: string;
}

/** Everything still to pay on active bookings, one per ticket (see the rules above). */
export function stillToPay(reports: readonly BookingReport[]): ToPay[] {
  const tickets = new Map<string, BookingReport[]>();
  for (const r of reports) if (isReal(r)) tickets.set(ticketKey(r), [...(tickets.get(ticketKey(r)) ?? []), r]);
  const out: ToPay[] = [];
  for (const group of tickets.values()) {
    const priced = group.filter((r) => r.is_deposit && r.total_cost != null && r.total_cost > 0 && r.currency);
    if (!priced.length) continue;
    if (group.some((r) => !r.is_deposit && (r.cost ?? 0) > 0)) continue; // the balance was paid
    const top = priced.reduce((a, z) => ((z.total_cost as number) > (a.total_cost as number) ? z : a));
    // One deposit reported twice (two travelers' reports of one payment) counts once.
    const seen = new Set<string>();
    let paid = 0;
    for (const r of group) {
      if (!r.is_deposit || !(r.cost ?? 0) || r.currency !== top.currency) continue;
      const k = r.payment_id?.trim() || `${r.cost}|${r.paid_on ?? ""}|${payerOf(r).toLowerCase()}`;
      if (seen.has(k)) continue;
      seen.add(k);
      paid += r.cost as number;
    }
    const amount = round2((top.total_cost as number) - paid);
    if (amount <= 0) continue;
    out.push({ report: top, target_id: top.target_id, amount, currency: top.currency as string, paid: round2(paid), payLater: paid === 0, payer: payerOf(top), ...(payerIdOf(top) ? { payer_id: payerIdOf(top) } : {}), ...(top.due_on ? { due_on: top.due_on } : {}) });
  }
  return out;
}
