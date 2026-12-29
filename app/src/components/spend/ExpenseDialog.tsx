import clsx from "clsx";
import { Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Dialog, DialogCancel, focusInvalid, useDirtyForm } from "@/components/Dialog";
import { ErrorSummary } from "@/components/ErrorSummary";
import { useConfirmFocus } from "@/lib/confirm-focus";
import { useDraft } from "@/lib/drafts";
import { t } from "@/i18n";
import { tripToday } from "@/lib/dates";
import { useFxFor } from "@/lib/fx";
import type { IndexedItem } from "@/lib/items";
import { usePeople } from "@/lib/people";
import { expenseConflict } from "@/lib/people-sync";
import { planningRates } from "@/components/budget/model";
import { useShownCurrency } from "@/lib/currency";
import { CATEGORY_META, fmtMoney, rowValue } from "@/lib/spend";
import { toast } from "@/lib/toast";
import { defaultDescription } from "@/lib/paid-prefill";
import { readSpendMemory, writeSpendMemory } from "@/lib/spend-memory";
import { withIds } from "@/lib/spend-wire";
import { tokenRow, useSpendPeople } from "@/lib/spend-people";
import { moneyText, parseMoney, splitPayload, splitState, type SplitState } from "@/lib/spend-split";
import { SplitEditor } from "./SplitEditor";
import { EXPENSE_CATEGORIES, type Expense, type ExpenseCategory, type ExpenseCurrency } from "@/shared/api";
import { locked, lockFx, rateLabel, rateValue } from "@/shared/fx";
import { cardCurrency, enterableCurrencies, tripSettings } from "@/shared/trip-settings";

function CategoryIcon({ category }: { category: ExpenseCategory }) {
  const Icon = CATEGORY_META[category].icon;
  return <Icon size={14} aria-hidden />;
}

const chipCls = (active: boolean) => clsx("chip press", active ? "border-ink bg-ink text-paper" : "bg-paper text-ink-2 hover:border-ink-3");

/** A new spend started from a "Did you pay for …?" prompt: for one plan item, just me, amount left to fill in. */
export interface ExpensePrefill {
  item_id: string;
  description: string;
  category: ExpenseCategory;
  date: string;
  currency: ExpenseCurrency;
  /** What the other person paid, shown under the amount as a guide ("Alex paid €1,574."). */
  hint?: string;
}

/**
 * Add or edit a spend. Defaults: paid by me, split between all three, today (in trip time).
 * From a prompt (`prefill`): its item, title, category, date and currency, for just me, amount empty.
 * Saves offline too: usePeople queues it and syncs when the phone is back online.
 *   <ExpenseDialog open={open} onClose={…} editing={expenseOrUndefined} prefill={fromPrompt} items={useItemIndex()} />
 * `items` names the linked plan item ("For Hillfield"); without it the item's id shows.
 */
export function ExpenseDialog({ open, onClose, editing, prefill, items }: { open: boolean; onClose: () => void; editing?: Expense; prefill?: ExpensePrefill; items?: Map<string, IndexedItem> }) {
  const people = usePeople();
  const uid = useId();
  const formId = `${uid}-form`;
  // People in the form are account ids (a person's token), shown by name: two members with one name stay two.
  const { tokens, label, meToken: me } = useSpendPeople(people.roster, { id: people.myId, name: people.myName });
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<ExpenseCurrency>(tripSettings().money.localCurrency);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<ExpenseCategory>("food");
  const [paidBy, setPaidBy] = useState(me);
  const [splitS, setSplitS] = useState<SplitState>({ mode: "even", people: tokens, amounts: {} });
  const [date, setDate] = useState(tripToday());
  // The plan item it's for (a prompt sets it; Unlink clears it).
  const [itemId, setItemId] = useState<string | null>(null);
  const linked = itemId ? items?.get(itemId) : undefined;
  // What the card actually charged, in another currency (optional). It becomes this spend's locked rate.
  const [showCard, setShowCard] = useState(false);
  const [charged, setCharged] = useState("");
  const [chargedCur, setChargedCur] = useState<ExpenseCurrency>(() => cardCurrency());
  const [errors, setErrors] = useState<{ amount?: string; description?: string; split?: string; charged?: string }>({});
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLInputElement>(null);
  const chargedRef = useRef<HTMLInputElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const { dirty, markClean } = useDirtyForm([amount, currency, description, category, paidBy, splitS, date, charged, chargedCur, itemId]);
  // Failed submits with more than one problem; a new number refocuses the summary.
  const [attempt, setAttempt] = useState(0);
  const deleteFocus = useConfirmFocus(confirmDelete);
  const draft = useDraft(
    `expense:${editing?.id ?? (prefill ? `new:${prefill.item_id}` : "new")}`,
    { amount, currency, description, category, paidBy, split: splitS.people, splitS, date, charged, chargedCur },
    { enabled: open, dirty },
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset the form only when the dialog opens or a different expense is edited, not when me/travelers refresh
  useEffect(() => {
    if (!open) return;
    const e = editing && tokenRow(editing, people.roster);
    const p = e ? undefined : prefill;
    setAmount(e ? moneyText(e.amount) : "");
    // "The same again": a new spend starts from what this person used last on this phone.
    const last = e || p ? {} : readSpendMemory({ id: people.myId, name: people.myName }, tokens);
    setCurrency(e?.currency ?? p?.currency ?? last.currency ?? tripSettings().money.localCurrency);
    setDescription(e?.description ?? p?.description ?? "");
    setCategory(e?.category ?? p?.category ?? "food");
    setPaidBy(e?.paid_by ?? last.paid_by ?? me);
    setSplitS(p ? { mode: "me", people: [me], amounts: {} } : e ? splitState(e, tokens, me) : { mode: "even", people: last.split ?? tokens, amounts: {} });
    setDate(e?.date ?? p?.date ?? tripToday());
    setItemId(e ? (e.item_id ?? null) : (p?.item_id ?? null));
    setShowCard(e?.charged_amount != null);
    setCharged(e?.charged_amount != null ? moneyText(e.charged_amount) : "");
    setChargedCur((e?.charged_currency as ExpenseCurrency | undefined) ?? cardCurrency(e?.currency));
    setErrors({});
    setAttempt(0);
    markClean();
    setConfirmDelete(false);
    const d = draft.load();
    if (d) {
      setAmount(d.amount);
      setCurrency(d.currency);
      setDescription(d.description);
      setCategory(d.category);
      setPaidBy(tokens.includes(d.paidBy) ? d.paidBy : me);
      setSplitS(d.splitS ?? { mode: "even", people: d.split.filter((p) => tokens.includes(p)), amounts: {} });
      setDate(d.date);
      setShowCard(!!d.charged);
      setCharged(d.charged);
      setChargedCur(d.chargedCur);
      toast(t.common.draftRestored);
    }
    // Start at Amount, but never take focus back after the person chose another field.
    const form = amountRef.current?.form;
    let fieldFocused = false;
    const onFocus = () => { fieldFocused = true; };
    form?.addEventListener("focusin", onFocus);
    const timer = setTimeout(() => {
      if (!fieldFocused && amountRef.current?.closest("dialog")?.open) amountRef.current.focus();
    }, 50);
    return () => {
      clearTimeout(timer);
      form?.removeEventListener("focusin", onFocus);
    };
  }, [open, editing, prefill]);

  
  const submit = async (ev?: FormEvent) => {
    ev?.preventDefault();
    if (busy) return;
    const n = parseMoney(amount, { currency });
    const card = showCard && charged.trim() ? parseMoney(charged, { currency: chargedCur }) : undefined;
    const next: typeof errors = {};
    if (!(Number.isFinite(n) && n > 0)) next.amount = t.money.justTheNumber(t.money.spend.amountExample);
    if (card !== undefined && !(Number.isFinite(card) && card > 0)) next.charged = t.money.cardNumberOnly("108.20");
    else if (card !== undefined && chargedCur === currency) next.charged = t.money.pickCardCurrency(currency);
    // A name is optional for a new spend: the kind and the day name it.
    if (!description.trim() && (editing || itemId)) next.description = t.money.spend.whatForError;
    const sp = splitPayload(splitS, Math.round(n * 100) / 100, me, tokens, { currency });
    if (sp.error === "pickOne") next.split = t.money.spend.pickOne;
    else if (sp.error === "adds") next.split = t.money.spend.splitMode.mustAdd;
    setErrors(next);
    const problems = errorItems(next);
    setAttempt(problems.length > 1 ? (a) => a + 1 : 0);
    if (problems.length > 1) return;
    if (problems.length) return focusInvalid(problems[0].target());
    setBusy(true);
    try {
      const { queued } = await people.saveExpense(
        withIds({
          kind: editing?.kind ?? "expense",
          paid_by: paidBy,
          amount: Math.round(n * 100) / 100,
          currency,
          description: description.trim() || defaultDescription(category, date),
          category,
          date,
          split: sp.split,
          // Sent as null to go back to an even split of one that was unequal.
          ...(sp.shares ? { shares: sp.shares } : editing?.shares ? { shares: null } : {}),
          ...(card !== undefined ? { charged_amount: Math.round(card * 100) / 100, charged_currency: chargedCur } : {}),
          // Sent when linked, or as null to unlink one that was.
          ...(itemId ? { item_id: itemId } : editing?.item_id ? { item_id: null } : {}),
        }, people.roster),
        editing?.id,
      );
      draft.clear();
      if (!editing) writeSpendMemory({ id: people.myId, name: people.myName }, { currency, paid_by: paidBy, ...(splitS.mode === "even" ? { split: splitS.people } : {}) });
      if (!queued) toast.success(editing ? t.money.spend.saved : t.money.spend.added);
      onClose();
    } catch (err) {
      /* friendly toast shown by usePeople */
      // Someone got there first: the edit is kept in Spend's "Couldn't sync" list with the choice to make there.
      if (expenseConflict(err)) {
        draft.clear();
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const { id, kind, paid_by, amount: paid, currency: cur, description: what, category: cat, date: day, split: who, shares: was, city, charged_amount, charged_currency, item_id } = tokenRow(editing, people.roster);
      await people.deleteExpense(id);
      draft.clear();
      // Offline, usePeople has already said it's deleted on this phone.
      if (people.connection === "online")
        toast.success(t.money.spend.deleted, {
          label: t.common.undo,
          onClick: () => {
            people
              .saveExpense(
                withIds({
                  kind, paid_by, amount: paid, currency: cur, description: what, category: cat, date: day, split: who,
                  ...(was ? { shares: was } : {}),
                  ...(city ? { city } : {}),
                  ...(charged_amount != null && charged_currency ? { charged_amount, charged_currency } : {}),
                  ...(item_id ? { item_id } : {}),
                }, people.roster),
                id,
              )
              .catch(() => {});
          },
        });
      onClose();
    } catch {
      /* toast shown */
    } finally {
      setBusy(false);
    }
  };

  // In the order they appear on screen.
  const errorItems = (e: typeof errors) =>
    [
      { message: e.amount, label: t.money.spend.amount, target: () => amountRef.current },
      { message: e.charged, label: t.money.yourCardCharged, target: () => chargedRef.current },
      { message: e.description, label: t.money.spend.whatFor, target: () => descRef.current },
      { message: e.split, label: t.money.spend.splitBetweenLabel, target: () => splitRef.current?.querySelector<HTMLElement>("button, input") },
    ].flatMap((item) => (item.message ? [{ ...item, message: item.message }] : []));

  // What this person typed for before, newest first, to tap instead of typing again.
  const isMe = people.isMe;
  const expensesList = people.expenses;
  const recent = useMemo(() => {
    const seen = new Set<string>();
    return [...(expensesList ?? [])]
      .filter((e) => e.kind === "expense" && isMe(e.created_by_id, e.created_by))
      .sort((a, z) => z.created_at.localeCompare(a.created_at))
      .map((e) => e.description)
      .filter((d) => (seen.has(d) ? false : (seen.add(d), true)))
      .slice(0, 4);
  }, [expensesList, isMe]);
  const canEdit = !editing || people.isMe(editing.created_by_id, editing.created_by) || people.isMe(editing.paid_by_id, editing.paid_by);
  const amountErrId = `${uid}-amount-err`;
  const descriptionErrId = `${uid}-description-err`;
  const splitErrId = `${uid}-split-err`;
  const chargedErrId = `${uid}-charged-err`;

  // Preview of the conversion the server will lock for this date.
  const dayRates = useFxFor(date);
  const amt = parseMoney(amount, { currency });
  const cardAmt = showCard && charged.trim() ? parseMoney(charged, { currency: chargedCur }) : undefined;
  const preview = locked(
    Number.isFinite(amt) && amt > 0
      ? lockFx(dayRates, amt, currency, cardAmt && cardAmt > 0 && chargedCur !== currency ? { charged_amount: cardAmt, charged_currency: chargedCur } : undefined)
      : undefined,
  );
  // What the Spend page will show for it, in the viewer's one currency, and the rate that gets it there:
  // the rate of this spend's date (or the card's), both into the local currency and into the display
  // currency. Nothing when it's already in the display currency (the page shows it exactly).
  const cur = useShownCurrency();
  const pageRates = planningRates(people.state?.fx_latest);
  const shown =
    preview &&
    rowValue({ amount: amt, currency, amount_local: preview.local, fx: preview.fx, charged_amount: cardAmt ?? null, charged_currency: cardAmt ? chargedCur : null } as Expense, cur, pageRates);
  // No preview when the day's rates have no rate for the page's currency (Q.3: unavailable, never NaN).
  const previewText =
    preview && shown && !shown.exact && shown.value !== null
      ? t.money.spend.shownAs(
          fmtMoney(shown.value, cur, "cents"),
          [
            currency !== tripSettings().money.localCurrency && rateLabel(currency, preview.fx, t.money.rateWords),
            cur !== tripSettings().money.localCurrency && rateLabel(cur, preview.fx, t.money.rateWords),
          ]
            .filter(Boolean)
            .join(" · "),
        )
      : undefined;
  const cardRate = preview?.fx.card ? rateValue(preview.fx.card, preview.fx) : undefined;
  const cardRateText = cardRate ? t.money.spend.cardRate(cardRate) : undefined;

  return (
    <Dialog
      open={open}
      onClose={() => {
        draft.clear();
        onClose();
      }}
      dirty={dirty || draft.restored}
      title={editing ? (editing.kind === "payment" ? t.money.spend.payment : t.money.spend.editSpend) : t.money.spend.addSpend}
      footer={
        <>
          {editing && canEdit && (
            confirmDelete ? (
              <span className="mr-auto flex items-center gap-1">
                <button ref={deleteFocus.keepRef} type="button" onClick={() => setConfirmDelete(false)} disabled={busy} className="btn btn-ghost">{t.money.keep}</button>
                <button type="button" onClick={remove} disabled={busy} className="btn btn-ghost text-accent"><Trash2 size={16} aria-hidden /> {t.money.spend.deleteSpend}</button>
              </span>
            ) : <button ref={deleteFocus.triggerRef} type="button" onClick={() => setConfirmDelete(true)} disabled={busy} className="btn btn-ghost mr-auto text-accent"><Trash2 size={16} aria-hidden /> {t.common.delete}</button>
          )}
          <DialogCancel />
          <button type="submit" form={formId} disabled={busy || !people.myName || !canEdit} className="btn btn-primary">
            {busy ? t.common.saving : t.common.save}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        {attempt > 0 && <ErrorSummary key={attempt} items={errorItems(errors)} />}
        <div className="grid grid-cols-[1fr_6.5rem] gap-2">
          <div>
            <label className="label" htmlFor={`${uid}-amt`}>
              {t.money.spend.amount}
            </label>
            <input
              id={`${uid}-amt`}
              ref={amountRef}
              inputMode="decimal"
              className="field text-lg tabular-nums"
              placeholder="0"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value);
                if (errors.amount) setErrors((x) => ({ ...x, amount: undefined }));
              }}
              aria-invalid={!!errors.amount}
              aria-required
              aria-describedby={errors.amount ? amountErrId : undefined}
            />
          </div>
          <div>
            <label className="label" htmlFor={`${uid}-cur`}>
              {t.money.currency}
            </label>
            <select id={`${uid}-cur`} className="field" value={currency} onChange={(e) => setCurrency(e.target.value as ExpenseCurrency)}>
              {enterableCurrencies().map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          {errors.amount && <p id={amountErrId} className="col-span-2 -mt-1 text-xs problem">{errors.amount}</p>}
          {!editing && prefill?.hint && !errors.amount && <p className="col-span-2 -mt-1 text-xs text-ink-3">{prefill.hint}</p>}
          {previewText && !errors.amount && <p className="col-span-2 -mt-1 text-xs text-ink-3">{previewText}</p>}
          {/* Always mounted, so the text is announced when it changes. */}
          <p role="status" className="sr-only">
            {!errors.amount && previewText}
          </p>
        </div>

        {editing?.kind !== "payment" &&
          (showCard ? (
            <div className="grid grid-cols-[1fr_6.5rem] gap-2">
              <div>
                <label className="label" htmlFor={`${uid}-charged`}>
                  {t.money.yourCardCharged}
                </label>
                <input
                  id={`${uid}-charged`}
                  ref={chargedRef}
                  inputMode="decimal"
                  className="field tabular-nums"
                  placeholder={t.money.spend.statementPlaceholder}
                  value={charged}
                  onChange={(e) => {
                    setCharged(e.target.value);
                    if (errors.charged) setErrors((x) => ({ ...x, charged: undefined }));
                  }}
                  aria-invalid={!!errors.charged}
                  aria-describedby={errors.charged ? chargedErrId : undefined}
                />
              </div>
              <div>
                <label className="label" htmlFor={`${uid}-charged-cur`}>
                  {t.money.chargedIn}
                </label>
                <select id={`${uid}-charged-cur`} className="field" value={chargedCur} onChange={(e) => setChargedCur(e.target.value as ExpenseCurrency)}>
                  {enterableCurrencies().filter((c) => c !== tripSettings().money.localCurrency).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
              {errors.charged ? (
                <p id={chargedErrId} role="alert" className="col-span-2 -mt-1 text-xs problem">{errors.charged}</p>
              ) : (
                <p className="col-span-2 -mt-1 text-xs text-ink-3">
                  {cardRateText ?? t.money.spend.cardOptional}{" "}
                  <button
                    type="button"
                    className="hit -my-1 inline-block py-1 underline"
                    onClick={() => {
                      setShowCard(false);
                      setCharged("");
                    }}
                  >
                    {t.common.remove}
                  </button>
                </p>
              )}
            </div>
          ) : (
            <button type="button" onClick={() => setShowCard(true)} className="hit -mt-3 -mb-1 justify-self-start py-1 text-xs font-medium text-ink-2 underline">
              {t.money.spend.addCard}
            </button>
          ))}

        <div>
          <label className="label" htmlFor={`${uid}-desc`}>
            {editing || itemId ? t.money.spend.whatFor : t.money.spend.descriptionOptional}
          </label>
          <input
            id={`${uid}-desc`}
            ref={descRef}
            className="field"
            placeholder={editing || itemId ? t.money.spend.whatForPlaceholder : defaultDescription(category, date)}
            value={description}
            maxLength={200}
            onChange={(e) => {
              setDescription(e.target.value);
              if (errors.description) setErrors((x) => ({ ...x, description: undefined }));
            }}
            aria-invalid={!!errors.description}
            aria-required={!!(editing || itemId)}
            aria-describedby={errors.description ? descriptionErrId : undefined}
            autoComplete="off"
          />
          {!editing && !itemId && !description && recent.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {recent.map((d) => (
                <button key={d} type="button" className={chipCls(false)} onClick={() => setDescription(d)}>
                  {d}
                </button>
              ))}
            </div>
          )}
          {errors.description && <p id={descriptionErrId} className="mt-1.5 text-xs problem">{errors.description}</p>}
          {itemId && (
            <p className="mt-1.5 text-xs text-ink-3">
              {t.money.spend.prompts.linkedTo(linked?.name_en ?? itemId)}{" "}
              <button type="button" className="hit -my-1 inline-block py-1 underline" onClick={() => setItemId(null)}>
                {t.money.spend.prompts.unlink}
              </button>
            </p>
          )}
        </div>

        {editing?.kind !== "payment" && (
          <div>
            <span className="label" id={`${uid}-cat`}>
              {t.money.spend.kind}
            </span>
            <div role="group" aria-labelledby={`${uid}-cat`} className="flex flex-wrap gap-1.5">
              {EXPENSE_CATEGORIES.map((c) => (
                <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className={chipCls(category === c)}>
                  <CategoryIcon category={c} /> {CATEGORY_META[c].label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <span className="label" id={`${uid}-paid`}>
            {t.money.spend.paidBy}
          </span>
          <div role="group" aria-labelledby={`${uid}-paid`} className="flex flex-wrap gap-1.5">
            {tokens.map((p) => (
              <button key={p} type="button" aria-pressed={paidBy === p} onClick={() => setPaidBy(p)} className={chipCls(paidBy === p)}>
                {p === me ? t.money.spend.me(label(p)) : label(p)}
              </button>
            ))}
          </div>
        </div>

        {editing?.kind !== "payment" && (
          <div>
            <span className="label" id={`${uid}-split`}>
              {t.money.spend.splitBetweenLabel}
            </span>
            <div ref={splitRef}>
              <SplitEditor travelers={tokens} label={label} me={me} amount={Number.isFinite(amt) ? amt : NaN} currency={currency} value={splitS} onChange={setSplitS} labelId={`${uid}-split`} errorId={errors.split ? splitErrId : undefined} />
            </div>
            {errors.split && <p id={splitErrId} role="alert" className="mt-1.5 text-xs problem">{errors.split}</p>}
          </div>
        )}

        <div>
          <label className="label" htmlFor={`${uid}-date`}>
            {t.money.spend.date}
          </label>
          <input id={`${uid}-date`} type="date" className="field" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </div>

        {!canEdit && <p className="text-xs text-ink-3">{t.money.spend.onlyThem(editing?.created_by ?? "", editing?.paid_by ?? "")}</p>}
        {!people.myName && <p className="text-xs text-ink-3">{t.money.spend.signInFirst}</p>}
      </form>
    </Dialog>
  );
}
