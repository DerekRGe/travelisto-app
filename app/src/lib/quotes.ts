/**
 * Price quotes: real prices the travelers saw (Trip.com, Booking.com, the operator's site, the
 * hotel…) as opposed to the repo's estimates. Helpers to turn a quote into a
 * trip total and to format both for the cards and the budget.
 *
 *   const qc = useQuoteContext();
 *   const n = normaliseQuote(q, qc);   // { unitLocal, totalLocal, total, multiplier, unitsLabel }
 *   fmtQuoteUnit(q)                    // "€2,100/night"
 *   fmtQuoteTotal(q, n)                // "€6,300 for 3 nights"
 *
 * Normalising: total = amount × (per_night → nights of the stay: the hotel's
 * check_in/check_out, else its city's first stay on the day files; per_person → the people
 * on it (3, or the leg's travelers); total → 1). Currencies convert at the
 * planning rate: the newest daily rate the app has (the same rates the Budget page uses); a
 * currency with no rate is not converted.
 */
import { useMemo } from "react";
import { locale, t } from "@/i18n";
import type { FxRates, PriceQuote, QuoteBasis, QuoteCurrency } from "@/shared/api";
import type { ContentBundle } from "@/shared/schema";
import { planningRates } from "@/components/budget/model";
import { rateOf, type RateSet } from "@/shared/fx";
import { currencySymbol, tripSettings } from "@/shared/trip-settings";
import { useContent } from "./content";
import { daysBetween } from "./dates";
import { zonedDate } from "./family-time";
import { clockTime24 } from "./time-format";
import { buildCities, citySlug } from "./items";
import { usePeople } from "./people";
import { partySize } from "@/lib/roster";

/** Rates by code, local currency per 1 unit (src/shared/fx.ts). */
export type Rates = RateSet;

export interface QuoteContext {
  rates: Rates;
  /** Nights of the stay for a hotel id (undefined for anything else / unknown dates). */
  nights: (targetId: string) => number | undefined;
  /** People a per-person price covers (3, or fewer for a leg only some of us take). */
  party: (targetId: string) => number;
}

export function buildQuoteContext(data: ContentBundle | undefined, latest?: FxRates | null): QuoteContext {
  const rates = planningRates(latest);
  // A hotel without its own dates is for its city's (first) stay on the day files (src/shared/stays.ts), never the
  // span from first arrival to last departure (a city slept in twice, apart).
  const cityNights = new Map<string, number>();
  for (const c of buildCities(data)) {
    const n = c.stays?.[0]?.nights ?? c.nights ?? 0;
    if (n > 0) cityNights.set(c.slug, n);
  }
  const hotelNights = new Map<string, number | undefined>();
  for (const h of data?.hotels ?? []) {
    const own = h.check_in && h.check_out ? daysBetween(h.check_in, h.check_out) : 0;
    hotelNights.set(h.id, own > 0 ? own : cityNights.get(citySlug(h.city)));
  }
  const legParty = new Map<string, number>();
  for (const l of data?.transport ?? []) {
    const t = l.travelers.trim().toLowerCase();
    legParty.set(l.id, t === "all" || !t ? partySize() : t.split(/[,&+]| and /).filter((x) => x.trim()).length);
  }
  return {
    rates,
    nights: (id) => hotelNights.get(id),
    party: (id) => legParty.get(id) ?? partySize(),
  };
}

export function useQuoteContext(): QuoteContext {
  const { data } = useContent();
  const latest = usePeople().state?.fx_latest;
  return useMemo(() => buildQuoteContext(data, latest), [data, latest]);
}

/** local currency per 1 unit of a quote currency, or undefined when the rates have none for it. */
export function localRate(cur: QuoteCurrency | string, rates: Rates): number | undefined {
  return rateOf(cur, rates);
}

export interface Normalised {
  /** How many units the amount is multiplied by (nights, people, or 1). */
  multiplier: number;
  /** "3 nights", "3 people", or "" for a total. */
  unitsLabel: string;
  /** Trip total in the quote's own currency. */
  total: number;
  /** Unit amount in local currency (undefined when the currency has no rate). */
  unitLocal?: number;
  /** Trip total in local currency (undefined when the currency has no rate). */
  totalLocal?: number;
  /** True when a per-night price had no known stay length (counted as 1 night). */
  nightsUnknown?: boolean;
}

export function normaliseQuote(q: Pick<PriceQuote, "target_id" | "amount" | "currency" | "basis">, qc: QuoteContext): Normalised {
  let multiplier = 1;
  let unitsLabel = "";
  let nightsUnknown = false;
  if (q.basis === "per_night") {
    const n = qc.nights(q.target_id);
    multiplier = n ?? 1;
    nightsUnknown = n === undefined;
    unitsLabel = t.money.nights(multiplier);
  } else if (q.basis === "per_person") {
    multiplier = qc.party(q.target_id);
    unitsLabel = t.money.people(multiplier);
  }
  const rate = localRate(q.currency, qc.rates);
  const total = q.amount * multiplier;
  return {
    multiplier,
    unitsLabel,
    total,
    unitLocal: rate !== undefined ? q.amount * rate : undefined,
    totalLocal: rate !== undefined ? total * rate : undefined,
    nightsUnknown,
  };
}

// ---------------------------------------------------------------- formatting

/** 2100 local currency -> "€2,100"; 149.5 XAB -> "XA$149.50". Whole amounts drop the decimals. */
export function fmtAmount(amount: number, currency: QuoteCurrency | string): string {
  const whole = Math.abs(amount - Math.round(amount)) < 0.005;
  const s = amount.toLocaleString(locale(), whole ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${currencySymbol(currency)}${s}`;
}
export const fmtLocal = (v: number) => fmtAmount(Math.round(v), tripSettings().money.localCurrency);

// Getters, so each read uses the current language.
export const BASIS_SUFFIX: Record<QuoteBasis, string> = {
  get per_night() {
    return t.money.basisSuffix.per_night;
  },
  get per_person() {
    return t.money.basisSuffix.per_person;
  },
  get total() {
    return t.money.basisSuffix.total;
  },
};
export const BASIS_LABEL: Record<QuoteBasis, string> = {
  get per_night() {
    return t.money.basis.per_night;
  },
  get per_person() {
    return t.money.basis.per_person;
  },
  get total() {
    return t.money.basis.total;
  },
};

/** "€2,100/night", "€380 pp", "€1,200 total" */
export const fmtQuoteUnit = (q: Pick<PriceQuote, "amount" | "currency" | "basis">) => `${fmtAmount(q.amount, q.currency)}${BASIS_SUFFIX[q.basis]}`;

/** "€6,300 for 3 nights" (undefined for a quote that's already a total). */
export function fmtQuoteTotal(q: Pick<PriceQuote, "currency" | "basis">, n: Normalised): string | undefined {
  if (q.basis === "total") return undefined;
  return t.money.forUnits(fmtAmount(n.total, q.currency), n.unitsLabel, !!n.nightsUnknown);
}

/**
 * A quote restated in the card's unit, so it reads like the estimates beside it: a hotel's stay total
 * becomes per night, a group total for a ticket becomes per person. Rounded to whole units. Keeps the
 * quote as it is (still "total") when the stay length is unknown or the basis already matches.
 *   inCardUnit({ amount: 712.26, currency: "XAB", basis: "total", target_id: "hotel-id" }, "per_night", qc)
 *   // -> { amount: 237, currency: "XAB", basis: "per_night" }
 */
export function inCardUnit<Q extends Pick<PriceQuote, "target_id" | "amount" | "currency" | "basis">>(
  q: Q,
  basis: QuoteBasis | undefined,
  qc: QuoteContext,
): Pick<PriceQuote, "amount" | "currency" | "basis"> {
  if (!basis || q.basis !== "total" || basis === "total") return q;
  const units = basis === "per_night" ? qc.nights(q.target_id) : qc.party(q.target_id);
  if (!units || units <= 1) return q;
  return { amount: Math.round(q.amount / units), currency: q.currency, basis };
}

/** ISO timestamp -> "1 Oct, 14:32" in the trip's own time zone (adds the year if it isn't this year there). */
export function fmtStamp(iso: string): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  const zone = tripSettings().timeZone;
  const part = (n: number, opts: Intl.DateTimeFormatOptions) => zonedDate(n, zone, "en-GB", opts);
  const year = Number(part(at, { year: "numeric" }));
  const yr = year !== Number(part(Date.now(), { year: "numeric" })) ? ` ${year}` : "";
  const day = Number(part(at, { day: "numeric" }));
  const month = Number(part(at, { month: "numeric" })) - 1;
  return t.money.stamp(`${t.common.dates.date(day, t.common.dates.months[month])}${yr}`, clockTime24(at, zone));
}

// ---------------------------------------------------------------- estimates
export interface Estimate {
  /** Low / high per unit in local currency (hi = lo for a single number; hi undefined for "800+"). */
  lo: number;
  hi?: number;
  basis: QuoteBasis;
  /** Display, e.g. "~€1,700/night", "~€700–950/night", "~€150–200 pp" */
  text: string;
}

const NUM = /(\d[\d,]*(?:\.\d+)?)(?:\s*[-–]\s*(\d[\d,]*(?:\.\d+)?))?(\+)?/;
const toN = (s: string) => Number(s.replace(/,/g, ""));

/**
 * Reads a repo estimate string ("1700", "700-950", "~40 entry + ~120 gondola",
 * "up to 565", "800+") into a local currency range. "free" / no number -> undefined.
 */
export function parseEstimate(v: string | undefined, basis: QuoteBasis): Estimate | undefined {
  if (!v || /^\s*free\b/i.test(v)) return undefined;
  let lo = 0;
  let hi: number | undefined = 0;
  let any = false;
  for (const seg of v.split(/\s\+\s|\s\+(?=\s*~?\d)/)) {
    const m = seg.match(NUM);
    if (!m) continue;
    any = true;
    const a = toN(m[1]);
    const b = m[2] ? toN(m[2]) : a;
    lo += a;
    hi = m[3] || hi === undefined ? undefined : hi + b;
  }
  if (!any || lo <= 0) return undefined;
  const f = (n: number) => Math.round(n).toLocaleString(locale());
  const range = hi === undefined ? `${f(lo)}+` : hi !== lo ? `${f(lo)}–${f(hi)}` : f(lo);
  return { lo, hi, basis, text: `~${tripSettings().money.localSymbol}${range}${BASIS_SUFFIX[basis]}` };
}

/**
 * "€400/night above estimate" / "€1,200 below estimate" / "within estimate".
 * Compares per unit when the quote and the estimate share a basis, else trip totals.
 */
export function vsEstimate(q: PriceQuote, e: Estimate | undefined, qc: QuoteContext, fmt: (local: number) => string = fmtLocal): { text: string; tone: "above" | "below" | "within" } | undefined {
  if (!e) return undefined;
  const n = normaliseQuote(q, qc);
  if (n.unitLocal === undefined || n.totalLocal === undefined) return undefined;
  const sameBasis = q.basis === e.basis;
  const scale = sameBasis ? 1 : normaliseQuote({ target_id: q.target_id, amount: 1, currency: tripSettings().money.localCurrency, basis: e.basis }, qc).total;
  const val = sameBasis ? n.unitLocal : n.totalLocal;
  const lo = e.lo * scale;
  const hi = e.hi === undefined ? Infinity : e.hi * scale;
  const suffix = sameBasis && q.basis !== "total" ? BASIS_SUFFIX[q.basis] : "";
  if (val > hi + 0.5) return { text: t.money.aboveEstimate(`${fmt(val - hi)}${suffix}`), tone: "above" };
  if (val < lo - 0.5) return { text: t.money.belowEstimate(`${fmt(lo - val)}${suffix}`), tone: "below" };
  return { text: t.money.withinEstimate, tone: "within" };
}
