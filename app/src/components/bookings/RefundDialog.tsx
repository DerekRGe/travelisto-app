import clsx from "clsx";
import { Link } from "react-router";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { t } from "@/i18n";
import { mayChangeBooking } from "@/lib/booked";
import { tripToday } from "@/lib/dates";
import { newClientKey, usePeople } from "@/lib/people";
import { isRefundOverLimit } from "@/lib/people-actions";
import { fmtPaid } from "@/lib/spend";
import { toast } from "@/lib/toast";
import { type ExpenseCurrency, type FxCurrency, type RefundStatus } from "@/shared/api";
import { enterableCurrencies, tripSettings } from "@/shared/trip-settings";
import type { CanonicalPayment } from "@/shared/payments";
import { Dialog, DialogCancel, focusInvalid, useDirtyForm } from "../Dialog";

/**
 * Refunds on a booking payment: what's come back (received or pending), and any fee. Until a
 * refund is received the booking still counts as paid, in Budget and in Settle up. Travelers only.
 *
 * The parent unmounts it on close, which loses the browser's own focus return, so `opener` gets focus back.
 *
 *   <RefundDialog open payment={payment} name="Peking Yard" opener={button} onClose={close} />
 */
export function RefundDialog({ open, onClose, payment, name, opener }: { open: boolean; onClose: () => void; payment: CanonicalPayment; name: string; opener?: HTMLElement | null }) {
  const people = usePeople();
  // One payment may have several reports: the refund goes on one of them and counts for the payment.
  const booking = payment.reports.find((r) => mayChangeBooking(r, { id: people.myId, name: people.myName })) ?? payment.reports[0];
  const uid = useId();
  const formId = `${uid}-form`;
  const m = t.money.bookings.refund;
  const [status, setStatus] = useState<RefundStatus>("received");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>(payment.currency ?? tripSettings().money.localCurrency);
  const [fee, setFee] = useState("");
  const [on, setOn] = useState(tripToday());
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  // One key per opening: tapping Save again after a dropped connection can't record it twice.
  const clientKey = useRef(newClientKey());
  const { dirty, markClean } = useDirtyForm([status, amount, currency, fee, on]);
  const refunds = (people.state?.refunds ?? []).filter((r) => payment.reports.some((b) => b.id === r.booking_id));

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when it opens
  useEffect(() => {
    if (!open) return;
    clientKey.current = newClientKey();
    setStatus("received");
    setAmount("");
    setCurrency(payment.currency ?? tripSettings().money.localCurrency);
    setFee("");
    setOn(tripToday());
    setError(undefined);
    markClean();
  }, [open, payment.id]);

  const close = () => {
    onClose();
    // After the sheet has gone. A row that's left the list (fully refunded) has nothing to go back to.
    setTimeout(() => {
      if (opener?.isConnected) opener.focus();
    }, 0);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const value = Number(amount.replace(/[, ]/g, ""));
    const feeValue = fee.trim() ? Number(fee.replace(/[, ]/g, "")) : undefined;
    if (!(Number.isFinite(value) && value > 0) || (feeValue !== undefined && !(Number.isFinite(feeValue) && feeValue >= 0))) {
      setError(m.amountError);
      focusInvalid(amountRef.current);
      return;
    }
    setBusy(true);
    try {
      await people.addRefund(booking.id, { status, amount: value, currency, ...(feeValue !== undefined ? { fee: feeValue } : {}), ...(status === "received" ? { refunded_on: on } : {}), client_key: clientKey.current });
      toast.success(m.saved);
      close();
    } catch (err) {
      // Other failures have the usual toast.
      if (isRefundOverLimit(err)) setError(m.tooMuch);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dirty={dirty}
      title={m.title}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={formId} disabled={busy || people.readOnly || !people.online} className="btn btn-primary">
            {busy ? t.common.saving : m.record}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        <span className="font-semibold text-ink">{name}</span>
        {payment.amount != null && payment.currency && <span className="tabular-nums"> · {fmtPaid(payment.amount, payment.currency as ExpenseCurrency)}</span>}
      </p>
      <Link className="hit mb-4 inline-block text-sm underline" to={`/bookings?open=${encodeURIComponent(payment.target_id)}`} onClick={close}>{m.viewBooking}</Link>
      <p className="mb-4 text-sm text-ink-2">{m.sharedNetHint}</p>
      {refunds.length === 0 ? (
        <p className="mb-4 text-sm text-ink-2">{m.noneRecorded}</p>
      ) : (
        <ul className="mb-4 divide-y divide-line">
          {refunds.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-sm">
              <span className="min-w-0 flex-1 text-ink">
                <span className="font-semibold tabular-nums">{fmtPaid(r.amount, r.currency as ExpenseCurrency)}</span>
                <span className="text-ink-3"> · {r.status === "received" ? m.received : m.pending}</span>
                {r.fee != null && r.fee > 0 && <span className="block text-xs text-ink-3">{m.fee}: {fmtPaid(r.fee, r.currency as ExpenseCurrency)}</span>}
              </span>
              <span className="flex flex-wrap gap-2">
                {r.status === "pending" && (
                  <button type="button" disabled={people.readOnly || !people.online} onClick={() => void people.setRefundStatus(r.booking_id, r.id, "received", tripToday()).catch(() => {})} className="btn btn-secondary btn-sm">
                    {m.markReceived}
                  </button>
                )}
                <button type="button" disabled={people.readOnly || !people.online} onClick={() => void people.removeRefund(r.booking_id, r.id).catch(() => {})} className="btn btn-ghost btn-sm">
                  {m.remove}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        <div role="group" aria-label={m.title} className="flex flex-wrap gap-1.5">
          {(["received", "pending"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)} className={clsx("chip press", status === s ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3")}>
              {s === "received" ? m.received : m.pending}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <div>
            <label className="label" htmlFor={`${uid}-amount`}>{m.amount}</label>
            <input id={`${uid}-amount`} ref={amountRef} inputMode="decimal" className="field tabular-nums" placeholder="0" value={amount} onChange={(e) => { setAmount(e.target.value); setError(undefined); }} aria-invalid={!!error} aria-describedby={error ? `${uid}-err` : undefined} />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-cur`}>{t.money.currency}</label>
            <select id={`${uid}-cur`} className="field" value={currency} onChange={(e) => setCurrency(e.target.value as FxCurrency)}>
              {enterableCurrencies().map((c) => <option key={c}>{c}</option>)}
            </select>
          </div>
          {error && <p id={`${uid}-err`} role="alert" className="col-span-2 -mt-1 text-xs problem">{error}</p>}
          {status === "pending" && !error && <p className="col-span-2 -mt-1 text-xs text-ink-3">{m.pendingHint}</p>}
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-fee`}>{m.fee} <span className="font-normal">{t.money.optional}</span></label>
          <input id={`${uid}-fee`} inputMode="decimal" className="field tabular-nums" placeholder="0" value={fee} onChange={(e) => setFee(e.target.value)} />
          <p className="mt-1 text-xs text-ink-3">{m.feeHint}</p>
        </div>
        {status === "received" && (
          <div>
            <label className="label" htmlFor={`${uid}-on`}>{m.receivedOn}</label>
            <input id={`${uid}-on`} type="date" className="field" value={on} onChange={(e) => e.target.value && setOn(e.target.value)} />
          </div>
        )}
      </form>
    </Dialog>
  );
}
