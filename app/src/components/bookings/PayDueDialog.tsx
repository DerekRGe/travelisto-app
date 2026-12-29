/**
 * "Paid" on something still to pay (src/shared/to-pay.ts): a hotel paid at check-in, or a deposit's balance. The
 * amount comes filled in and stays editable (the card fee or the minibar can change it), then who paid and when. It
 * becomes a real payment at the rate locked on that day (worker/bookings.ts POST /bookings/:id/paid), so Spend and
 * Settle up count it from then on. Opened from anywhere with openPayDialog(bookingId); mounted once as <PayDialogHost />.
 *
 *   openPayDialog("bk-nwon7p0b")
 */
import clsx from "clsx";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { t } from "@/i18n";
import { tripToday } from "@/lib/dates";
import { usePeople } from "@/lib/people";
import { moneyText, parseMoney } from "@/lib/spend-split";
import { idOfName } from "@/lib/spend-wire";
import { toast } from "@/lib/toast";
import { dueWords, fmtDue, useToPay, type DueItem } from "@/lib/to-pay";
import { type FxCurrency } from "@/shared/api";
import { enterableCurrencies } from "@/shared/trip-settings";

let current: { id: string; nonce: number } | null = null;
let nonce = 0;
const subs = new Set<() => void>();
const get = () => current;
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
const set = (next: typeof current) => {
  current = next;
  subs.forEach((f) => f());
};

/** Open "Mark as paid" for the booking report that carries what's still to pay. */
export function openPayDialog(bookingId: string) {
  set({ id: bookingId, nonce: ++nonce });
}

/** Mount once near the app root. Closes by itself once there's nothing left to pay on that booking. */
export function PayDialogHost() {
  const req = useSyncExternalStore(subscribe, get, get);
  const due = useToPay().find((d) => d.report.id === req?.id);
  if (!req || !due) return null;
  return <PayDueDialog key={req.nonce} due={due} onClose={() => set(null)} />;
}

const chipCls = (active: boolean) => clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3");

function PayDueDialog({ due, onClose }: { due: DueItem; onClose: () => void }) {
  const people = usePeople();
  const uid = useId();
  const m = t.money.toPay;
  const me = people.myName ?? "";
  const [amount, setAmount] = useState(moneyText(due.amount));
  const [currency, setCurrency] = useState<FxCurrency>((enterableCurrencies() as readonly string[]).includes(due.currency) ? (due.currency as FxCurrency) : enterableCurrencies()[0]);
  const [paidBy, setPaidBy] = useState(people.travelers.includes(due.payer) ? due.payer : me);
  const [paidOn, setPaidOn] = useState(tripToday());
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => amountRef.current?.select(), 50);
    return () => clearTimeout(timer);
  }, []);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const n = parseMoney(amount, { currency });
    if (!(Number.isFinite(n) && n > 0)) {
      setError(m.amountError);
      amountRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await people.payBooking(due.report.id, {
        amount: Math.round(n * 100) / 100,
        currency,
        paid_by: paidBy ? idOfName(paidBy, people.roster) : undefined,
        paid_on: paidOn,
        ...(due.report.version != null ? { expected_version: due.report.version } : {}),
      });
      toast.success(m.saved);
      onClose();
    } catch {
      /* friendly toast shown by usePeople */
    } finally {
      setBusy(false);
    }
  };

  const errId = `${uid}-err`;
  return (
    <Dialog
      open
      onClose={onClose}
      title={m.dialogTitle}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={`${uid}-form`} disabled={busy || people.readOnly || !people.online} className="btn btn-primary">
            {busy ? t.common.saving : t.common.act.paid}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        <span className="font-semibold text-ink">{due.title}</span> · {dueWords(due)}. {m.dialogIntro(fmtDue(due.amount, due.currency))}
      </p>
      <form id={`${uid}-form`} onSubmit={submit} noValidate className="grid gap-4">
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <div>
            <label className="label" htmlFor={`${uid}-amount`}>
              {m.amount}
            </label>
            <input
              id={`${uid}-amount`}
              ref={amountRef}
              inputMode="decimal"
              className="field tabular-nums"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                if (error) setError(undefined);
              }}
              aria-invalid={!!error}
              aria-describedby={error ? errId : undefined}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-cur`}>
              {t.money.currency}
            </label>
            <select id={`${uid}-cur`} className="field" value={currency} onChange={(e) => setCurrency(e.target.value as FxCurrency)}>
              {enterableCurrencies().map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          {error && (
            <p id={errId} role="alert" className="col-span-2 -mt-1 text-xs problem">
              {error}
            </p>
          )}
        </div>
        {people.travelers.length > 1 && (
          <div>
            <span className="label" id={`${uid}-who`}>
              {m.whoPaid}
            </span>
            <div role="group" aria-labelledby={`${uid}-who`} className="flex flex-wrap gap-1.5">
              {people.travelers.map((name) => (
                <button key={name} type="button" aria-pressed={paidBy === name} onClick={() => setPaidBy(name)} className={chipCls(paidBy === name)}>
                  {name}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-ink-3">{t.money.bookings.paidByHint}</p>
          </div>
        )}
        <div>
          <label className="label" htmlFor={`${uid}-on`}>
            {m.paidOn}
          </label>
          <input id={`${uid}-on`} type="date" className="field" value={paidOn} onChange={(e) => e.target.value && setPaidOn(e.target.value)} />
          <p className="mt-1.5 text-xs text-ink-3">{t.money.bookings.paidRateHint}</p>
        </div>
      </form>
    </Dialog>
  );
}
