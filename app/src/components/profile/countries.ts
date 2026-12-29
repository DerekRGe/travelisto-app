/**
 * Countries to pick a passport's nationality from: every ISO 3166-1 alpha-2 code the browser can name in the page's language, sorted by
 * that name. No list is written here (engine rule 3): the browser's own region names are the list. A code outside it can still be
 * stored (the schema checks the shape only) and is shown as the code.
 */
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]);
const cache = new Map<string, [string, string][]>();

export function countryOptions(locale: string): [string, string][] {
  const hit = cache.get(locale);
  if (hit) return hit;
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "region", fallback: "none" });
  } catch {
    names = null;
  }
  const out: [string, string][] = [];
  if (names) {
    const A = 65;
    for (let i = 0; i < 26; i++)
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i, A + j);
        if (NOT_COUNTRIES.has(code)) continue;
        let name: string | undefined;
        try {
          name = names.of(code);
        } catch {
          name = undefined;
        }
        if (name && name !== code) out.push([code, name]);
      }
  }
  out.sort((a, b) => a[1].localeCompare(b[1], locale));
  cache.set(locale, out);
  return out;
}

/** A country's name in the page's language, or its code where the browser has none. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region", fallback: "code" }).of(code) ?? code;
  } catch {
    return code;
  }
}
