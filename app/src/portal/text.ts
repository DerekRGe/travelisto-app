/**
 * The portal's words. The portal is not a trip, so it cannot use `@/i18n` (which reads the trip's settings as it loads): it takes
 * the one catalogue area it needs, `auth`, in both languages, and follows the language the Worker put on the page (`<html lang>`,
 * chosen from `?lang=` or the browser: worker/auth-instance.ts `langOfRequest`).
 */
import { auth as en } from "@/i18n/en/auth";
import { auth as esMX } from "@/i18n/es-MX/auth";
import { newtrip as newEn } from "@/i18n/en/newtrip";
import { newtrip as newEs } from "@/i18n/es-MX/newtrip";
import { look as lookEn } from "@/i18n/en/look";
import { look as lookEs } from "@/i18n/es-MX/look";
import { catalogue as catalogueEn } from "@/i18n/en/catalogue";
import { catalogue as catalogueEs } from "@/i18n/es-MX/catalogue";
import { admin as adminEn } from "@/i18n/en/admin";
import { admin as adminEs } from "@/i18n/es-MX/admin";
import { profile as profileEn } from "@/i18n/en/profile";
import { profile as profileEs } from "@/i18n/es-MX/profile";
import { byHand as handEn } from "@/i18n/en/byHand";
import { byHand as handEs } from "@/i18n/es-MX/byHand";
import { handProfile } from "@/lib/by-hand-profile";

export type PortalLang = "en" | "es-MX";
export type PortalText = typeof en;

export const portalLang = (): PortalLang => (typeof document !== "undefined" && document.documentElement.lang.toLowerCase().startsWith("es") ? "es-MX" : "en");

/** The text in the page's language. Read while rendering, never into a module-level constant. */
export const text = (): PortalText => (portalLang() === "es-MX" ? (esMX as PortalText) : en);

/** The setup form's text in the page's language (newtrip.ts in src/i18n/en and src/i18n/es-MX). */
export const newTripText = (): typeof newEn => (portalLang() === "es-MX" ? newEs : newEn);

/** The theme picker's text in the page's language (look.ts in src/i18n/en and src/i18n/es-MX). */
export const lookText = (): typeof lookEn => (portalLang() === "es-MX" ? lookEs : lookEn);

/** The trip profile's text in the page's language (profile.ts in src/i18n/en and src/i18n/es-MX): the setup form's profile steps. */
export const profileText = (byHand = false): typeof profileEn => {
  const p = portalLang() === "es-MX" ? profileEs : profileEn;
  return byHand ? handProfile(p, byHandText().profile) : p;
};

/** What the portal says where the host runs no assistant (byHand.ts, roadmap G.9). */
export const byHandText = (): typeof handEn => (portalLang() === "es-MX" ? handEs : handEn);

/** The admin section's text in the page's language (admin.ts in src/i18n/en and src/i18n/es-MX, roadmap U.5). */
export const adminText = (): typeof adminEn => (portalLang() === "es-MX" ? adminEs : adminEn);

/** The catalogue admin screen's text in the page's language (catalogue.ts in src/i18n/en and src/i18n/es-MX). */
export const catalogueText = (): typeof catalogueEn => (portalLang() === "es-MX" ? catalogueEs : catalogueEn);

/** The languages the portal has text for, in the order its buttons show them. */
export const PORTAL_LANGS: readonly PortalLang[] = ["en", "es-MX"];

/** The same page in another language (a reload: the Worker writes the language into the page). */
export function langHref(lang: PortalLang): string {
  const u = new URL(location.href);
  u.searchParams.set("lang", lang);
  return `${u.pathname}${u.search}`;
}

/** The Intl locale for dates: Australian English like the trip app, Mexican Spanish. */
export const portalLocale = (): string => (portalLang() === "es-MX" ? "es-MX" : "en-AU");

/** "8–14 Feb 2027", from two ISO dates (UTC, so no time zone shifts the day). Null when either is not a date. */
export function formatDateRange(start: string, end: string, locale = portalLocale()): string | null {
  const a = new Date(`${start}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  const f = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return f.formatRange(a, b);
}

export function formatDate(iso: string, locale = portalLocale()): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(d);
}
