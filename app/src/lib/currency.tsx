/**
 * Display currency for prices across the app (Explore cards, map pins, Budget, Spend). Stored per device;
 * the repo's estimates stay in local currency and convert at the planning rates (the Budget page's rates).
 *
 * The currencies offered are the trip's own (roadmap D.3, `money.currencies` in its settings), never a list in the code: its
 * travelers' home currencies and its destinations', set when the trip was made, plus any a traveler added since. Only those
 * with an exchange rate are offered; the page says which have none.
 *
 *   const money = useMoney();
 *   money.text("250-350")          // "~XA$54–75" (free-text repo price; words kept)
 *   money.estimate(est)            // "~XA$370/night"
 *   money.local(2100)              // "XA$452"
 *   <CurrencyToggle />             // the trip's currencies as a switch, with "Add a currency" for a traveler
 */
import { Plus } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Dialog, DialogCancel } from "@/components/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { locale, t } from "@/i18n";
import type { FxRates, PriceQuote } from "@/shared/api";
import { currencyName, isoCurrencies } from "@/shared/currencies";
import { hasRate, localPer, ratesOf, toLocal, type RateSet } from "@/shared/fx";
import { currencySymbol, installTripSettings, tripCurrencies, tripSettings, type CurrencyCode } from "@/shared/trip-settings";
import { usePeople } from "./people";
import { ApiError, api } from "./people-api";
import { BASIS_SUFFIX, fmtAmount, useQuoteContext, type Estimate, type Rates } from "./quotes";
import { toast } from "./toast";

export type DisplayCurrency = CurrencyCode;

/** The trip's currencies that can be shown with these rates (the trip's own always), in the trip's order. */
export const displayCurrencies = (rates?: RateSet | null, list: readonly string[] = tripCurrencies()): DisplayCurrency[] => list.filter((c) => hasRate(c, rates));
/** The trip's currencies these rates have nothing for: prices cannot be shown in them. */
export const currenciesWithoutRate = (rates?: RateSet | null, list: readonly string[] = tripCurrencies()): DisplayCurrency[] => list.filter((c) => !hasRate(c, rates));

const key = () => `${tripSettings().storagePrefix}:currency`;

const Ctx = createContext<{ cur: DisplayCurrency; setCur: (c: DisplayCurrency) => void; currencies: DisplayCurrency[]; setCurrencies: (l: DisplayCurrency[]) => void } | null>(null);

function readCur(): DisplayCurrency {
  const fallback = tripCurrencies().includes(tripSettings().money.defaultDisplayCurrency) ? tripSettings().money.defaultDisplayCurrency : tripSettings().money.localCurrency;
  try {
    const v = localStorage.getItem(key());
    return v && tripCurrencies().includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [cur, setState] = useState<DisplayCurrency>(readCur);
  const [currencies, setList] = useState<DisplayCurrency[]>(() => tripCurrencies());
  const setCur = useCallback((c: DisplayCurrency) => {
    setState(c);
    try {
      localStorage.setItem(key(), c);
    } catch {
      /* ignore */
    }
  }, []);
  /** A currency was added (here, or seen in the settings from the server): the trip's settings and every switch follow. */
  const setCurrencies = useCallback((list: DisplayCurrency[]) => {
    const s = tripSettings();
    installTripSettings({ ...s, money: { ...s.money, currencies: list } });
    setList(tripCurrencies());
  }, []);
  const value = useMemo(() => ({ cur, setCur, currencies, setCurrencies }), [cur, setCur, currencies, setCurrencies]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDisplayCurrency() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDisplayCurrency must be used inside <CurrencyProvider>");
  return v;
}

/**
 * The currency prices show in on this page: the person's choice while it has a rate, else the trip's own (a currency whose rate
 * the app does not have yet, or no longer has, never shows a price it cannot work out).
 */
export function useShownCurrency(): DisplayCurrency {
  const { cur } = useDisplayCurrency();
  const latest = usePeople().state?.fx_latest;
  return shownCurrency(cur, latest);
}
export const shownCurrency = (cur: DisplayCurrency, latest?: FxRates | RateSet | null): DisplayCurrency => (hasRate(cur, latest) ? cur : tripSettings().money.localCurrency);

/**
 * Local currency per unit of `cur` at the planning rates, or undefined when they have none (Q.3). Every formatter below then shows the
 * amount in the trip's own currency, under its own symbol, rather than a made-up or NaN figure in `cur`.
 */
const perUnit = (cur: string, r: Rates) => localPer(cur, r);

/** local currency amount in `cur`, rounded to whole units: "XA$452". In the trip's own currency when there is no rate for `cur`. */
export function fmtFromLocal(local: number, cur: DisplayCurrency, r: Rates): string {
  const k = perUnit(cur, r);
  if (k === undefined) return `${tripSettings().money.localSymbol}${Math.round(local).toLocaleString(locale())}`;
  return `${currencySymbol(cur)}${Math.round(local / k).toLocaleString(locale())}`;
}

// A number or range in a repo price string: "1,700", "250-350", "XAB 800-1000" (not the "3" in "split 3").
const NUM_G = /(?<!split\s|[\d,.])(?:(?:[A-Z]{3}|[A-Z]{2}\$)\s*)?(\d[\d,]*(?:\.\d+)?)(?:\s*[-–]\s*(\d[\d,]*(?:\.\d+)?))?/g;

/**
 * A repo price string (local currency) in `cur`, keeping its words: "250-350" -> "XA$54–75",
 * "~40 entry + ~120 gondola" -> "~XA$9 entry + ~XA$26 gondola". Free text without a number is untouched.
 */
export function fmtLocalText(v: string | undefined, cur: DisplayCurrency, r: Rates): string | undefined {
  if (!v) return undefined;
  const k = perUnit(cur, r);
  const n = (s: string) => Number(s.replace(/,/g, "")) / (k as number);
  const f = (x: number) => Math.round(x).toLocaleString(locale());
  return v.replace(NUM_G, (_, a: string, b?: string) => {
    if (cur === tripSettings().money.localCurrency || k === undefined) return `${tripSettings().money.localSymbol}${a}${b ? `–${b}` : ""}`;
    return `${currencySymbol(cur)}${f(n(a))}${b ? `–${f(n(b))}` : ""}`;
  });
}

/** A repo estimate in `cur`: "~XA$370/night", "~XB$23–30 pp". */
export function fmtEstimate(e: Estimate, cur: DisplayCurrency, r: Rates): string {
  const k = perUnit(cur, r);
  if (cur === tripSettings().money.localCurrency || k === undefined) return e.text;
  const f = (x: number) => Math.round(x / k).toLocaleString(locale());
  const range = e.hi === undefined ? `${f(e.lo)}+` : f(e.hi) !== f(e.lo) ? `${f(e.lo)}–${f(e.hi)}` : f(e.lo);
  return `~${currencySymbol(cur)}${range}${BASIS_SUFFIX[e.basis]}`;
}

/** Formatters bound to the viewer's display currency and the planning rates. */
export function useMoney() {
  const { cur: chosen } = useDisplayCurrency();
  const { rates } = useQuoteContext();
  const cur = shownCurrency(chosen, rates);
  return useMemo(
    () => ({
      cur,
      rates,
      /** Repo price string (local currency) -> display currency, words kept. */
      text: (v?: string) => fmtLocalText(v, cur, rates),
      /** Parsed estimate -> display currency. */
      estimate: (e: Estimate) => fmtEstimate(e, cur, rates),
      /** A local currency amount -> display currency. */
      local: (v: number) => fmtFromLocal(v, cur, rates),
      /** A quote's unit price in the display currency ("≈XA$452/night"), or undefined when it's already in it or has no rate. */
      quoteUnit: (q: Pick<PriceQuote, "amount" | "currency" | "basis">) => {
        const local = toLocal(q.amount, q.currency, rates);
        if (q.currency === cur || local === undefined) return undefined;
        return `≈${fmtFromLocal(local, cur, rates)}${BASIS_SUFFIX[q.basis]}`;
      },
      /** Any amount (local currency or a quote currency) -> display currency, or undefined when it's already in it or has no rate. */
      convert: (amount: number, from: string) => {
        const local = toLocal(amount, from, rates);
        return from === cur || local === undefined ? undefined : fmtFromLocal(local, cur, rates);
      },
      /** The original local currency figure, for a tooltip next to a converted one. */
      original: (v: number) => fmtAmount(Math.round(v), tripSettings().money.localCurrency),
    }),
    [cur, rates],
  );
}

/** Who may add a currency to the trip: a traveler who can write (the Worker checks the same, POST /api/trip/currencies). */
export const canAddCurrency = (people: Pick<ReturnType<typeof usePeople>, "isTraveler" | "isFamily" | "readOnly">): boolean => people.isTraveler && !people.isFamily && !people.readOnly;

/** The most options a switch shows side by side (DESIGN.md: two to four); more become a list to pick from. */
const MAX_SEGMENTS = 4;

/**
 * "Show prices in": the trip's currencies that have a rate, as a switch (a list when there are more than four), hidden when there
 * is only one. A traveler also gets "Add a currency" (roadmap D.3); a currency on the trip with no rate is named underneath, in
 * plain words. Changes prices everywhere in the app.
 */
export function CurrencyToggle({ className, fill, bare = false }: { className?: string; fill?: boolean; /** The switch alone, where the choice is only this person's (Settings, Display): adding a currency changes the trip and sits with the trip's settings, and the row there says which currencies have no rate. */ bare?: boolean }) {
  const { cur, setCur, currencies } = useDisplayCurrency();
  const people = usePeople();
  const latest = people.state?.fx_latest;
  const rates = useMemo(() => ({ rates: ratesOf(latest) }), [latest]);
  const options = displayCurrencies(rates, currencies);
  const missing = bare ? [] : currenciesWithoutRate(rates, currencies);
  const shown = shownCurrency(cur, rates);
  const canAdd = !bare && canAddCurrency(people);
  const id = useId();
  if (options.length <= 1 && !canAdd && !missing.length) return null;
  return (
    <div className={className} data-testid="currency-switch">
      <div className="flex flex-wrap items-center gap-2">
        {options.length > MAX_SEGMENTS ? (
          <label className="flex items-center gap-2 text-sm text-ink-2" htmlFor={`${id}-cur`}>
            <span>{t.money.showPricesIn}</span>
            <select id={`${id}-cur`} className="field h-9 w-auto py-0" value={shown} onChange={(e) => setCur(e.target.value)}>
              {options.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
        ) : options.length > 1 ? (
          <Segmented fill={fill} label={t.money.showPricesIn} value={shown} onChange={setCur} className={fill ? "min-w-0 flex-1" : undefined} options={options.map((c) => ({ id: c, label: c, ariaLabel: currencyName(c, locale()) }))} />
        ) : null}
        {canAdd && <AddCurrency onAdded={setCur} />}
      </div>
      {missing.length > 0 && (
        <p className="mt-1.5 text-xs text-ink-3" data-testid="currency-no-rate">
          {t.money.currencies.noRate(missing.join(", "), missing.length)}
        </p>
      )}
    </div>
  );
}

/** Every currency the runtime knows that the trip does not have yet, by name in the reader's language. */
function addable(have: readonly string[]): { code: string; name: string }[] {
  const lang = locale();
  return isoCurrencies()
    .filter((c) => !have.includes(c))
    .map((code) => ({ code, name: currencyName(code, lang) }))
    .sort((a, b) => a.name.localeCompare(b.name, lang));
}

/** Why a currency was not added, in the reader's words. */
function addError(e: unknown): string {
  const w = t.money.currencies;
  if (e instanceof ApiError) {
    if (e.code === "no_rate") return w.noRateToAdd;
    if (e.code === "rates_unavailable") return w.ratesUnavailable;
    if (e.code === "too_many") return w.tooMany;
    if (e.code === "unknown_currency" || e.code === "invalid") return w.unknown;
    if (e.status === 403) return w.travelersOnly;
    if (e.status === 0) return w.offline;
  }
  return w.failed;
}

/**
 * "Add a currency" (roadmap D.3): a traveler picks any currency, and once the rate source has a daily rate for it, it is on the
 * trip for everyone: offered in every switch and every amount field. Needs a connection (the rate is checked there and then).
 */
export function AddCurrency({ onAdded, className }: { onAdded?: (code: string) => void; className?: string }) {
  const { currencies, setCurrencies } = useDisplayCurrency();
  const people = usePeople();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const id = useId();
  const w = t.money.currencies;
  const online = people.connection !== "offline";
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when it opens
  useEffect(() => {
    if (!open) return;
    setCode("");
    setError(undefined);
    setBusy(false);
  }, [open]);
  const choices = useMemo(() => (open ? addable(currencies) : []), [open, currencies]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!code) {
      setError(w.pickOne);
      return;
    }
    if (!online) {
      setError(w.offline);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<{ currencies: string[]; added: boolean }>("POST", "/api/trip/currencies", { code });
      setCurrencies(r.currencies);
      await people.refresh().catch(() => {});
      onAdded?.(code);
      setOpen(false);
      toast.success(w.added(code));
    } catch (err) {
      setError(addError(err));
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className={className ?? "btn btn-ghost btn-sm"} onClick={() => setOpen(true)}>
        <Plus size={16} aria-hidden /> {w.add}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={w.addTitle}
        footer={
          <>
            <DialogCancel />
            <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy}>
              {busy ? w.adding : w.addButton}
            </button>
          </>
        }
      >
        <form id={`${id}-form`} className="grid gap-3" onSubmit={(e) => void submit(e)} noValidate>
          <p className="text-copy text-ink-2">{w.addLede}</p>
          <div className="grid gap-1">
            <label className="label" htmlFor={`${id}-code`}>
              {w.currency}
            </label>
            <select id={`${id}-code`} className="field" value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-err` : undefined}>
              <option value="">{w.choose}</option>
              {choices.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} · {c.code}
                </option>
              ))}
            </select>
          </div>
          {!online && <p className="text-sm text-ink-2">{w.offline}</p>}
          {error && (
            <p id={`${id}-err`} role="alert" className="text-sm font-medium text-accent">
              {error}
            </p>
          )}
        </form>
      </Dialog>
    </>
  );
}
