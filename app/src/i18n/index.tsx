/**
 * The app's languages: English (the source) and Mexican Spanish. Interface text lives in typed
 * catalogs, one file per area: `src/i18n/en/<area>.ts` and its translation `src/i18n/es-MX/<area>.ts`
 * (typed `typeof` the English one, so a missing Spanish string fails `npm run check`).
 *
 *   import { t, locale } from "@/i18n";
 *   <button>{t.common.save}</button>
 *   t.home.votesLeft(3)                         // strings with numbers or names are functions
 *   new Intl.NumberFormat(locale()).format(n)   // "en-AU" / "es-MX"
 *
 * `t` is a live binding: it always points at the current language's catalog. Read it while rendering
 * or in an event handler, never into a module-level constant (that would freeze the first language).
 * Changing the language remounts the app under <LangProvider>, so every screen re-renders.
 *
 * The choice is saved per person on the server (`/api/me` → `lang`, `PUT /api/me/prefs`) and cached
 * on this device so the first paint is already in the right language. Until someone picks, the app
 * follows the browser (any Spanish → es-MX).
 */
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { isLang, type Lang } from "@/shared/languages";
import { tripSettings } from "@/shared/trip-settings";
import { en, type Catalog } from "./en";
import { esMX } from "./es-MX";

export type { Lang } from "@/shared/languages";
export type { Catalog } from "./en";

export const CATALOGS: Record<Lang, Catalog> = { en, "es-MX": esMX };
/** BCP 47 tags for Intl (dates, numbers). The trip group is Australian, hence en-AU. */
const LOCALES: Record<Lang, string> = { en: "en-AU", "es-MX": "es-MX" };
const KEY = `${tripSettings().storagePrefix}:lang`;

export function browserLang(): Lang {
  const langs = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return tripSettings().languages.includes("es-MX") && langs.some((l) => l?.toLowerCase().startsWith("es")) ? "es-MX" : "en";
}

function readLang(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    if (isLang(v) && tripSettings().languages.includes(v)) return v;
  } catch {
    /* ignore */
  }
  return browserLang();
}

let current: Lang = readLang();
/** The current language's interface text. */
export let t: Catalog = CATALOGS[current];
export const lang = (): Lang => current;
export const locale = (): string => LOCALES[current];

const listeners = new Set<(l: Lang) => void>();
/** Runs `f` after every language change (e.g. to reload the plan in that language). */
export function onLangChange(f: (l: Lang) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function apply(l: Lang) {
  const changed = l !== current;
  current = l;
  t = CATALOGS[l];
  if (typeof document !== "undefined") document.documentElement.lang = l;
  if (changed) for (const f of listeners) f(l);
}
apply(current);

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void } | null>(null);

export function LangProvider({ children }: { children: ReactNode }) {
  const [value, setValue] = useState<Lang>(current);
  const setLang = useCallback((l: Lang) => {
    apply(l);
    try {
      localStorage.setItem(KEY, l);
    } catch {
      /* ignore */
    }
    setValue(l);
  }, []);
  const ctx = useMemo(() => ({ lang: value, setLang }), [value, setLang]);
  return <Ctx.Provider value={ctx}>{children}</Ctx.Provider>;
}

/** Re-mounts its children when the language changes, so nothing keeps text from the old one. */
export function LangKeyed({ children }: { children: ReactNode }) {
  return <Fragment key={useLang().lang}>{children}</Fragment>;
}

/** Outside <LangProvider> (unit tests) it still works; changes then apply without a re-render. */
const standalone = { get lang() { return current; }, setLang: apply };

export function useLang(): { lang: Lang; setLang: (l: Lang) => void } {
  return useContext(Ctx) ?? standalone;
}

/**
 * Follows the language saved on the person's account once /api/me answers (another device may have
 * changed it). Rendered inside PeopleProvider.
 */
export function useAccountLang(saved: Lang | null | undefined) {
  const { setLang } = useLang();
  // Only when the saved value changes: a pick on this device is saved first, so it never bounces back.
  useEffect(() => {
    if (saved && saved !== current && tripSettings().languages.includes(saved)) setLang(saved);
  }, [saved, setLang]);
}
