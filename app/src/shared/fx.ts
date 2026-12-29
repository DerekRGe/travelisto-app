/**
 * Exchange-rate maths shared by the worker and the app. Rates are local currency per 1 unit of each currency, by ISO code:
 * `rates: { "XAB": 4.65 }` says 1 XAB = 4.65 in the trip's own currency. Which currencies a trip has is trip data
 * (`money.currencies`, src/shared/trip-settings.ts); this file names none.
 *
 *   const { fx, local } = lockFx(rates, 500, localCode, { charged_amount: 108.2, charged_currency: "XAB" })
 *   convert(local, "XAB", fx)            // 108.2: the card's own rate wins for XAB
 *
 * A money record keeps the rates of the day it was paid (its "lock"), so later rate moves never change
 * what a past spend, deposit or booking cost. Planning estimates use the newest daily rates instead.
 *
 * Records saved before roadmap D.3 keep their lock's rates as lower-case keys of their own (`{ "xab": 4.65 }`, the shape
 * the engine then had). They are read as they are: `rateOf` looks in `rates` first, then at the lower-case key.
 */
import type { Charged, FxCurrency, FxLock, FxRates } from "./api";
import { tripSettings } from "./trip-settings";

/**
 * Anything that carries rates: a day's rates, a lock, the budget's planning rates. `rates` by code; a lock written before D.3
 * has its rates as lower-case keys of its own instead.
 */
export type RateSet = { readonly rates?: Readonly<Record<string, number>> };

/** Local currency per 1 unit of `cur`, or undefined when these rates have none for it. The trip's own currency is 1. */
export function rateOf(cur: FxCurrency | string, r: RateSet | null | undefined): number | undefined {
  if (cur === tripSettings().money.localCurrency) return 1;
  if (!r) return undefined;
  const v = r.rates?.[cur] ?? (r as Record<string, unknown>)[cur.toLowerCase()];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

/** True when `cur` can be converted with these rates. */
export const hasRate = (cur: FxCurrency | string, r: RateSet | null | undefined) => rateOf(cur, r) !== undefined;

/**
 * Local currency per 1 unit of `cur`, or undefined when these rates have none for it.
 *
 * A conversion without a rate is UNAVAILABLE (roadmap Q.3, N4): `localPer`, `toLocal` and `convert` answer undefined, never NaN
 * and never 0, so the type makes every caller say what it shows instead (the trip's own currency, "unavailable", an unknown
 * balance). A lock made before a currency joined the trip has no rate for it, and the newest rates having one does not change that.
 */
export const localPer = (cur: FxCurrency | string, r: RateSet | null | undefined): number | undefined => rateOf(cur, r);

/** `amount` in `cur` → local currency; undefined when there is no rate for `cur`. */
export const toLocal = (amount: number, cur: FxCurrency | string, r: RateSet | null | undefined): number | undefined => {
  const k = rateOf(cur, r);
  return k === undefined || !Number.isFinite(amount) ? undefined : amount * k;
};

/** local currency → `cur`; undefined when there is no rate for `cur`. */
export const convert = (local: number, cur: FxCurrency | string, r: RateSet | null | undefined): number | undefined => {
  const k = rateOf(cur, r);
  return k === undefined || !Number.isFinite(local) ? undefined : local / k;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** The rates a lock or a day carries, by code, whatever shape it was stored in. */
export function ratesOf(r: RateSet | null | undefined): Record<string, number> {
  if (!r) return {};
  if (r.rates) return { ...r.rates };
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r as Record<string, unknown>)) if (/^[a-z]{3}$/.test(k) && typeof v === "number" && v > 0) out[k.toUpperCase()] = v;
  return out;
}

/**
 * Lock a payment to the day's rates. When the card charge is in another currency, that currency's rate
 * becomes the card's effective rate, so converting the record back gives exactly what was charged.
 * `{ fx: null, local: null }` when the day's rates have none for `currency`: the record is saved unlocked and the timer
 * locks it once a rate exists (worker/fx.ts fxCron).
 */
/** A payment locked to its day's rates. */
export type Locked = { fx: FxLock; local: number };

/** The lock, or undefined when there was none to make (no rate for its currency). */
export const locked = (l: Locked | { fx: null; local: null } | undefined): Locked | undefined => (l?.fx ? (l as Locked) : undefined);

export function lockFx(rates: FxRates, amount: number, currency: FxCurrency | string, charged?: Charged): Locked | { fx: null; local: null } {
  const exact = toLocal(amount, currency, rates);
  if (exact === undefined) return { fx: null, local: null };
  const local = round2(exact);
  const fx: FxLock = { date: rates.date, rate_date: rates.rate_date, rates: ratesOf(rates), source: rates.source, card: null };
  const c = charged?.charged_currency;
  if (c && c !== tripSettings().money.localCurrency && c !== currency && charged?.charged_amount && charged.charged_amount > 0) {
    fx.rates[c] = round4(local / charged.charged_amount);
    fx.card = c;
  }
  return { fx, local };
}

/**
 * Reference rates come as "1 local currency = x of each"; flip them to local currency per unit. Every positive rate in the
 * answer is kept; a currency the source does not serve is simply absent.
 */
export function fromEcb(date: string, rateDate: string, perLocal: Record<string, number>): FxRates {
  const rates: Record<string, number> = {};
  for (const [code, v] of Object.entries(perLocal)) if (/^[A-Z]{3}$/.test(code) && typeof v === "number" && v > 0) rates[code] = round4(1 / v);
  return { date, rate_date: rateDate, rates, source: "ecb" };
}

/** "1 XAB = €4.6512"; undefined when these rates have none for `cur`. */
export function rateValue(cur: FxCurrency | string, fx: RateSet): string | undefined {
  const r = localPer(cur, fx);
  return r === undefined ? undefined : `1 ${cur} = ${tripSettings().money.localSymbol}${r.toFixed(r < 10 ? 4 : 2)}`;
}

/** Words for where a rate came from; the app passes its language's (t.money.rateWords). */
export interface RateWords {
  card: string;
  ecb: (date: string) => string;
  estimated: string;
}
const EN_RATE_WORDS: RateWords = { card: "card rate", ecb: (d) => `ECB ${d}`, estimated: "estimated rate" };

/** "1 XAB = €4.6512 (ECB 2026-10-02)"; undefined when the lock has no rate for `cur`. */
export function rateLabel(cur: FxCurrency | string, fx: FxLock, words: RateWords = EN_RATE_WORDS): string | undefined {
  const value = rateValue(cur, fx);
  if (value === undefined) return undefined;
  const how = fx.card === cur ? words.card : fx.source === "ecb" ? words.ecb(fx.rate_date) : words.estimated;
  return `${value} (${how})`;
}
