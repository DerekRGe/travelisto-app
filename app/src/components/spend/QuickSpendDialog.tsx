/**
 * "Paid" in one step: a sheet with one field, the amount. Everything else comes from the stop (lib/paid-prefill.ts)
 * and shows as one summary line with Change. Saving closes at once with an Undo toast; the write goes through
 * the spend outbox, so it never waits for the network. Opened by openSpendDialog() (PaidButton.tsx), mounted once
 * as <SpendDialogHost /> in the shell.
 */
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { tripToday } from "@/lib/dates";
import { cityName, useCities, useItemIndex } from "@/lib/items";
import { defaultDescription, paidPrefill } from "@/lib/paid-prefill";
import { usePeople } from "@/lib/people";
import { newExpenseId } from "@/lib/people-sync";
import { CATEGORY_META, fmtPaid, splitLabel } from "@/lib/spend";
import { closeSpendRequest, getSpendRequest, subscribeSpendRequest, type SpendDialogRequest } from "@/lib/spend-dialog";
import { readSpendMemory, writeSpendMemory } from "@/lib/spend-memory";
import { withIds } from "@/lib/spend-wire";
import { useSpendPeople } from "@/lib/spend-people";
import { moneyText, parseMoney, splitPayload, splitState, type SplitState } from "@/lib/spend-split";
import { toast } from "@/lib/toast";
import { EXPENSE_CATEGORIES, type ExpenseCategory, type ExpenseCurrency } from "@/shared/api";
import { enterableCurrencies, tripSettings } from "@/shared/trip-settings";
import { useSyncExternalStore } from "react";
import { SplitEditor } from "./SplitEditor";

const chipCls = (active: boolean) => clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3");

/** Mount once near the app root. */
export function SpendDialogHost() {
  const req = useSyncExternalStore(subscribeSpendRequest, getSpendRequest, getSpendRequest);
  if (!req) return null;
  return <QuickSpendDialog key={req.nonce} req={req} onClose={closeSpendRequest} />;
}

export function QuickSpendDialog({ req, onClose }: { req: SpendDialogRequest; onClose: () => void }) {
  const people = usePeople();
  const { data } = useContent();
  const index = useItemIndex();
  const cities = useCities();
  const uid = useId();
  // People in the form are account ids (a person's token), shown by name: two members with one name stay two.
  const { tokens, label: nameOf, meToken: me } = useSpendPeople(people.roster, { id: people.myId, name: people.myName });
  // The form starts from the stop once; later content refreshes don't rewrite what's typed.
  const [pre] = useState(() => paidPrefill({ item: req.itemId ? index.get(req.itemId) : undefined, date: req.date, me, travelers: tokens, content: data, today: tripToday(), cityLabel: (slug) => cityName(cities, slug).en }));
  const last = useMemo(() => readSpendMemory({ id: people.myId, name: people.myName }, tokens), [people.myId, people.myName, tokens]);
  const [amount, setAmount] = useState(req.amount ? moneyText(req.amount) : "");
  const [currency, setCurrency] = useState<ExpenseCurrency>(last.currency ?? tripSettings().money.localCurrency);
  const [category, setCategory] = useState<ExpenseCategory>(pre.category);
  const [description, setDescription] = useState(pre.generated ? "" : pre.description);
  const [date, setDate] = useState(pre.date);
  const [paidBy, setPaidBy] = useState(me);
  const [splitS, setSplitS] = useState<SplitState>(() => (pre.item_id ? splitState({ amount: 0, split: pre.split, paid_by: me }, tokens, me) : { mode: "even", people: last.split ?? pre.split, amounts: {} }));
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const amountRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => amountRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);

  const n = parseMoney(amount, { currency });
  const what = description.trim() || defaultDescription(category, date);
  const split = splitPayload(splitS, Math.round(n * 100) / 100, me, tokens, { currency });
  const label = [pre.item_id ? what : "", CATEGORY_META[category].label, splitS.mode === "amounts" ? t.money.spend.splitUneven : splitLabel((split.split.length ? split.split : splitS.people).map(nameOf), tokens.map(nameOf))].filter(Boolean).join(" · ");

  const submit = (ev?: FormEvent) => {
    ev?.preventDefault();
    if (!(Number.isFinite(n) && n > 0)) {
      setError(t.money.justTheNumber(t.money.spend.amountExample));
      amountRef.current?.focus();
      return;
    }
    const sp = splitPayload(splitS, Math.round(n * 100) / 100, me, tokens, { currency });
    if (sp.error) {
      setMore(true);
      setError(sp.error === "pickOne" ? t.money.spend.pickOne : t.money.spend.splitMode.mustAdd);
      return;
    }
    const id = newExpenseId();
    const value = Math.round(n * 100) / 100;
    // TODO(receipts): `req.files` isn't saved. Attachments belong to bookings (worker/attachments.ts, target_id = a plan item);
    // spends have no file storage yet, so a receipt photo is accepted by the API and dropped.
    const saving = people.saveExpense(
      withIds({
        kind: "expense",
        paid_by: paidBy,
        amount: value,
        currency,
        description: what,
        category,
        date,
        split: sp.split,
        ...(sp.shares ? { shares: sp.shares } : {}),
        ...(pre.city ? { city: pre.city } : {}),
        ...(pre.item_id ? { item_id: pre.item_id } : {}),
      }, people.roster),
      id,
    );
    writeSpendMemory({ id: people.myId, name: people.myName }, { currency, ...(splitS.mode === "even" ? { split: splitS.people } : {}) });
    saving.catch(() => {
      /* friendly toast shown by usePeople */
    });
    onClose();
    toast.success(t.money.spend.quick.saved(fmtPaid(value, currency), what), { label: t.common.undo, onClick: () => void people.deleteExpense(id).catch(() => {}) });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={pre.item_id ? t.money.spend.quick.title : t.money.spend.addSpend}
      footer={
        <>
          <DialogCancel />
          <button type="submit" form={`${uid}-form`} disabled={!people.myName} className="btn btn-primary min-h-11 min-w-28">
            {t.common.save}
          </button>
        </>
      }
    >
      <form id={`${uid}-form`} onSubmit={submit} noValidate className="grid gap-4">
        <div>
          <label className="label" htmlFor={`${uid}-amt`}>{t.money.spend.amount}</label>
          <input
            id={`${uid}-amt`}
            ref={amountRef}
            inputMode="decimal"
            enterKeyHint="done"
            className="field text-display tabular-nums"
            placeholder="0"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setError(undefined);
            }}
            aria-invalid={!!error}
            autoComplete="off"
          />
          {error && <p role="alert" className="mt-1.5 text-xs problem">{error}</p>}
        </div>
        <Segmented label={t.money.currency} value={currency} onChange={setCurrency} options={enterableCurrencies().map((c) => ({ id: c, label: c }))} fill />
        <p className="text-sm text-ink-2 [overflow-wrap:anywhere]">
          {label}{" "}
          <button type="button" className="hit inline-block py-1 font-medium underline" aria-expanded={more} onClick={() => setMore((m) => !m)}>
            {more ? t.money.spend.quick.done : t.money.spend.quick.change}
          </button>
        </p>
        {req.files?.length ? <p className="text-xs text-ink-3">{t.money.spend.quick.receiptLater}</p> : null}
        {more && (
          <div className="grid gap-4">
            <div>
              <label className="label" htmlFor={`${uid}-desc`}>{t.money.spend.descriptionOptional}</label>
              <input id={`${uid}-desc`} className="field" value={description} maxLength={200} placeholder={defaultDescription(category, date)} onChange={(e) => setDescription(e.target.value)} autoComplete="off" />
              {!pre.item_id && !description && <Recent city={pre.city} onPick={setDescription} />}
            </div>
            <div>
              <span className="label" id={`${uid}-cat`}>{t.money.spend.kind}</span>
              <div role="group" aria-labelledby={`${uid}-cat`} className="flex flex-wrap gap-1.5">
                {EXPENSE_CATEGORIES.map((c) => (
                  <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className={chipCls(category === c)}>
                    {CATEGORY_META[c].label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="label" id={`${uid}-paid`}>{t.money.spend.paidBy}</span>
              <div role="group" aria-labelledby={`${uid}-paid`} className="flex flex-wrap gap-1.5">
                {tokens.map((p) => (
                  <button key={p} type="button" aria-pressed={paidBy === p} onClick={() => setPaidBy(p)} className={chipCls(paidBy === p)}>
                    {p === me ? t.money.spend.me(nameOf(p)) : nameOf(p)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="label" id={`${uid}-split`}>{t.money.spend.splitBetweenLabel}</span>
              <SplitEditor travelers={tokens} label={nameOf} me={me} amount={Number.isFinite(n) ? n : NaN} currency={currency} value={splitS} onChange={setSplitS} labelId={`${uid}-split`} />
            </div>
            <div>
              <label className="label" htmlFor={`${uid}-date`}>{t.money.spend.date}</label>
              <input id={`${uid}-date`} type="date" className="field" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

/** What this person typed for before in this city (or anywhere), to tap instead of typing. */
function Recent({ city, onPick }: { city?: string; onPick: (d: string) => void }) {
  const people = usePeople();
  const list = useMemo(() => {
    const seen = new Set<string>();
    const mine = people.expenses.filter((e) => e.kind === "expense");
    const here = city ? mine.filter((e) => e.city === city) : [];
    return [...(here.length ? here : mine)]
      .sort((a, z) => z.created_at.localeCompare(a.created_at))
      .map((e) => e.description)
      .filter((d) => (seen.has(d) ? false : (seen.add(d), true)))
      .slice(0, 4);
  }, [people.expenses, city]);
  if (!list.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5" aria-label={t.money.spend.quick.recent}>
      {list.map((d) => (
        <button key={d} type="button" className={chipCls(false)} onClick={() => onPick(d)}>
          {d}
        </button>
      ))}
    </div>
  );
}
