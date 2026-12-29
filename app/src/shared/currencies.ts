/**
 * Currencies in general, for every trip (roadmap D.3): the ISO 4217 list the runtime knows, a currency's name and symbol, and a
 * country's currency. Nothing here names a currency of one trip: a trip's own list is trip data (`money.currencies`,
 * src/shared/trip-settings.ts). The list and the names come from the runtime (Intl); a country's currency comes from the data
 * file beside this one (src/shared/data/country-currency.ts, ISO 3166 country code → ISO 4217 code).
 *
 *   isoCurrencies()                  // every code the runtime knows, sorted
 *   currencyName("XAB", "es-MX")     // its name in that language, or the code
 *   symbolFor("XAB")                 // "XA$", "€", or the code and a space when it has no symbol of its own
 *   countryCurrency("XA")            // the currency of a passport's or a destination's country, or undefined
 */
import { COUNTRY_CURRENCY } from "./data/country-currency";
import { LANGS } from "./languages";

let isoList: readonly string[] | null = null;

/** Every ISO 4217 code the runtime knows (Intl), sorted; empty where the runtime has no list. */
export function isoCurrencies(): readonly string[] {
  if (isoList) return isoList;
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("currency") ?? [];
  } catch {
    all = [];
  }
  isoList = [...new Set(all.filter((c) => /^[A-Z]{3}$/.test(c)))].sort();
  return isoList;
}

/** True for a code the runtime knows as a currency (every code passes where the runtime has no list). */
export function isKnownCurrency(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  const all = isoCurrencies();
  return all.length === 0 || all.includes(code);
}

/** A currency's own name in `locale` ("Euro"), or its code where the runtime has no name for it. */
export function currencyName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "currency" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Symbols several currencies share: written with the first two letters of the code in front ("XA$"), so they stay apart. */
const SHARED_SYMBOL = /^[$¥]$/;

/**
 * The symbol written before an amount in `code`, the same in every language: the runtime's English symbol, with the code's
 * first two letters in front of a symbol several currencies share; a code with no symbol of its own is written as the code and
 * a space ("XAB 1,000").
 */
export function symbolFor(code: string): string {
  let sym = code;
  try {
    sym = new Intl.NumberFormat("en", { style: "currency", currency: code, currencyDisplay: "symbol" }).formatToParts(1).find((p) => p.type === "currency")?.value ?? code;
  } catch {
    sym = code;
  }
  if (SHARED_SYMBOL.test(sym)) return `${code.slice(0, 2)}${sym}`;
  if (/^\p{L}+$/u.test(sym)) return `${sym} `;
  return sym;
}

/** The currency of a country (an ISO 3166 code such as a passport's nationality), or undefined when the data has none. */
export function countryCurrency(country: string): string | undefined {
  return COUNTRY_CURRENCY[country.toUpperCase()];
}

/**
 * The country a typed name means ("Japan", "japón"), by its name in `locale` or any language the app has, or undefined. Used to propose the
 * currency of where the trip goes; the person always confirms it.
 */
export function countryFromName(name: string, locale: string): string | undefined {
  const want = fold(name);
  if (!want) return undefined;
  const namers = [...new Set([locale, ...LANGS])].flatMap((l) => {
    try {
      return [new Intl.DisplayNames([l], { type: "region" })];
    } catch {
      return [];
    }
  });
  for (const code of Object.keys(COUNTRY_CURRENCY)) {
    for (const n of namers) {
      const label = n.of(code);
      if (label && fold(label) === want) return code;
    }
  }
  return undefined;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
