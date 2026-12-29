import clsx from "clsx";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  type QuoteBasis,
  type QuoteCurrency,
} from "@/shared/api";
import { t } from "@/i18n";
import { siteName } from "@/lib/booking";
import { usePeople } from "@/lib/people";
import { useDraft } from "@/lib/drafts";
import { BASIS_LABEL } from "@/lib/quotes";
import { toast } from "@/lib/toast";
import { Dialog, DialogCancel, useDirtyForm } from "../Dialog";
import { enterableCurrencies, tripSettings } from "@/shared/trip-settings";

const CUR_KEY = `${tripSettings().storagePrefix}:quote-currency`;
const readCur = (): QuoteCurrency => {
  try {
    const v = localStorage.getItem(CUR_KEY);
    return (enterableCurrencies() as readonly string[]).includes(v ?? "")
      ? (v as QuoteCurrency)
      : tripSettings().money.localCurrency;
  } catch {
    return tripSettings().money.localCurrency;
  }
};
const writeCur = (c: QuoteCurrency) => {
  try {
    localStorage.setItem(CUR_KEY, c);
  } catch {
    /* private mode */
  }
};

const ALL_BASES: readonly QuoteBasis[] = ["per_night", "per_person", "total"];

/** Saved as they are (English); the chips show their t.money.sources label. */
export const DEFAULT_SOURCES = [
  "Booking.com",
  "Viator",
  "Operator / hotel direct",
  "Other",
];

/**
 * "Add price": records a real price someone saw (amount, currency, per night /
 * per person / total, where, link, note). The server stamps the date and time.
 *
 *   <AddQuoteDialog open={open} onClose={() => setOpen(false)} targetId={h.id} itemName={h.name_en}
 *     defaultBasis="per_night" defaultUrl={prefilled} sources={["Trip.com", "Booking.com", "Hotel direct", "Other"]} />
 */
export function AddQuoteDialog({
  open,
  onClose,
  targetId,
  itemName,
  defaultBasis = "per_person",
  defaultUrl,
  sources = DEFAULT_SOURCES,
  context,
  bases = ALL_BASES,
}: {
  open: boolean;
  onClose: () => void;
  targetId: string;
  itemName: string;
  defaultBasis?: QuoteBasis;
  /** Prefills the link (e.g. the pre-filled Trip.com search) and picks its site chip. */
  defaultUrl?: string;
  /** "Where" chips; the last one is treated as "Other" (free text). */
  sources?: string[];
  /** One line under the item name, e.g. "8–11 Nov · 3 nights · 3 adults". */
  context?: string;
  /** Basis chips to offer (default all three; transport legs drop "Per night"). */
  bases?: readonly QuoteBasis[];
}) {
  const people = usePeople();
  const uid = useId();
  const formId = `${uid}-form`;
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<QuoteCurrency>(tripSettings().money.localCurrency);
  const [basis, setBasis] = useState<QuoteBasis>(defaultBasis);
  const [source, setSource] = useState<string | null>(null);
  const [other, setOther] = useState("");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; url?: string }>({});
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  const otherChip = sources[sources.length - 1];
  const { dirty, markClean } = useDirtyForm([amount, currency, basis, source, other, url, note]);
  const draft = useDraft(`quote:${targetId}`, { amount, currency, basis, source, other, url, note }, { enabled: open, dirty });

  // Fresh form every time it opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog opens or its defaults change; sources is a constant list
  useEffect(() => {
    if (!open) return;
    setAmount("");
    setCurrency(readCur());
    setBasis(defaultBasis);
    const site = defaultUrl ? siteName(defaultUrl) : undefined;
    setSource(site && sources.includes(site) ? site : null);
    setOther("");
    setUrl(defaultUrl ?? "");
    setNote("");
    setErrors({});
    markClean();
    const d = draft.load();
    if (d) {
      setAmount(d.amount);
      setCurrency(d.currency);
      setBasis(d.basis);
      setSource(d.source);
      setOther(d.other);
      setUrl(d.url);
      setNote(d.note);
      toast(t.common.draftRestored);
    }
    setTimeout(() => amountRef.current?.focus(), 50);
  }, [open, defaultBasis, defaultUrl]);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const raw = amount.trim().replace(/[$,\sA-Za-z]/g, "");
    const n = Number(raw);
    const link = url.trim();
    const next: typeof errors = {};
    if (!raw) next.amount = t.money.quotes.enterPrice;
    else if (!Number.isFinite(n) || n <= 0)
      next.amount = t.money.justTheNumber("2100");
    if (link && !/^https?:\/\/\S+$/i.test(link))
      next.url = t.money.quotes.fullLink;
    setErrors(next);
    if (next.amount) return amountRef.current?.focus();
    if (next.url) return urlRef.current?.focus();
    const where = source === otherChip ? other.trim() : (source ?? "");
    setBusy(true);
    try {
      await people.addQuote({
        target_id: targetId,
        amount: Math.round(n * 100) / 100,
        currency,
        basis,
        source: where || undefined,
        url: link || undefined,
        note: note.trim() || undefined,
      });
      writeCur(currency);
      draft.clear();
      toast.success(t.money.quotes.added);
      onClose();
    } catch {
      /* friendly toast shown by usePeople */
    } finally {
      setBusy(false);
    }
  };

  const amountErrId = `${uid}-amount-err`;
  const urlErrId = `${uid}-url-err`;
  const chipCls = (active: boolean) =>
    clsx(
      "chip press",
      active
        ? "border-ink bg-ink text-paper"
        : "bg-paper text-ink-2 hover:border-ink-3",
    );

  return (
    <Dialog
      open={open}
      onClose={() => {
        draft.clear();
        onClose();
      }}
      dirty={dirty || draft.restored}
      title={t.money.quotes.addPrice}
      footer={
        <>
          <DialogCancel />
          <button
            type="submit"
            form={formId}
            disabled={busy || people.readOnly || !people.online}
            className="btn btn-primary"
          >
            {busy ? t.common.saving : t.money.quotes.savePrice}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-2">
        <span className="font-semibold text-ink">{itemName}</span>
        {context && <span className="block text-xs text-ink-3">{context}</span>}
        <span className="mt-1 block text-xs text-ink-3">
          {t.money.quotes.intro}
        </span>
      </p>
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4">
        <div>
          <label className="label" htmlFor={`${uid}-amount`}>
            {t.money.quotes.price}
          </label>
          <input
            id={`${uid}-amount`}
            ref={amountRef}
            inputMode="decimal"
            autoComplete="off"
            className="field text-lg tabular-nums"
            placeholder={t.money.quotes.pricePlaceholder}
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              if (errors.amount)
                setErrors((x) => ({ ...x, amount: undefined }));
            }}
            aria-invalid={!!errors.amount}
            aria-required
            aria-describedby={errors.amount ? amountErrId : undefined}
          />
          {errors.amount && (
            <p
              id={amountErrId}
              className="mt-1.5 text-xs font-medium text-accent"
            >
              {errors.amount}
            </p>
          )}
          <div
            role="group"
            aria-label={t.money.currency}
            className="mt-2 flex flex-wrap gap-1.5"
          >
            {enterableCurrencies().map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={currency === c}
                onClick={() => setCurrency(c)}
                className={chipCls(currency === c)}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="label" id={`${uid}-basis`}>
            {t.money.quotes.thatPriceIs}
          </span>
          <div
            role="group"
            aria-labelledby={`${uid}-basis`}
            className="flex flex-wrap gap-1.5"
          >
            {bases.map((b) => (
              <button
                key={b}
                type="button"
                aria-pressed={basis === b}
                onClick={() => setBasis(b)}
                className={chipCls(basis === b)}
              >
                {b === "total" ? t.money.quotes.totalForAll : BASIS_LABEL[b]}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="label" id={`${uid}-where`}>
            {t.money.quotes.where} <span className="font-normal">{t.money.optional}</span>
          </span>
          <div
            role="group"
            aria-labelledby={`${uid}-where`}
            className="flex flex-wrap gap-1.5"
          >
            {sources.map((s) => {
              const active = source === s;
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setSource(active ? null : s);
                    if (s === otherChip && !active)
                      setTimeout(() => otherRef.current?.focus(), 0);
                  }}
                  className={chipCls(active)}
                >
                  {t.money.sources[s] ?? s}
                </button>
              );
            })}
          </div>
          {source === otherChip && (
            <>
            <label className="sr-only" htmlFor={`${uid}-other`}>
              {t.money.quotes.whereOther}
            </label>
            <input
              id={`${uid}-other`}
              ref={otherRef}
              className="field mt-2"
              placeholder={t.money.quotes.wherePlaceholder}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              autoComplete="off"
              maxLength={200}
            />
            </>
          )}
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-url`}>
            {t.money.quotes.link} <span className="font-normal">{t.money.optional}</span>
          </label>
          <input
            id={`${uid}-url`}
            ref={urlRef}
            type="url"
            inputMode="url"
            autoComplete="off"
            className="field"
            placeholder="https://…"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (errors.url) setErrors((x) => ({ ...x, url: undefined }));
            }}
            aria-invalid={!!errors.url}
            aria-describedby={errors.url ? urlErrId : undefined}
          />
          {errors.url && (
            <p
              id={urlErrId}
              className="mt-1.5 text-xs font-medium text-accent"
            >
              {errors.url}
            </p>
          )}
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-note`}>
            {t.money.quotes.note} <span className="font-normal">{t.money.optional}</span>
          </label>
          <textarea
            id={`${uid}-note`}
            rows={2}
            maxLength={2000}
            className="field py-2"
            placeholder={t.money.quotes.notePlaceholder}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        {(people.readOnly || !people.online) && (
          <p className="text-xs text-ink-3">
            {t.money.offlineSave}
          </p>
        )}
      </form>
    </Dialog>
  );
}
