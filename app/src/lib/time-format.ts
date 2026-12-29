/**
 * Clock times in the reader's own format (F7): 12-hour where their language and region use it (en-CA, en-AU,
 * en-US, es-MX), 24-hour where theirs does (en-GB, es-ES, fr…). The region comes from the browser's languages when
 * one matches the app's language, else from the app's own locale. The traveler's itinerary abroad stays 24-hour
 * (it doesn't use this); everything printed to family does.
 *
 *   clockTime(Date.now(), "Asia/Singapore")             // "2:14 pm" or "14:14"
 *   viewerLocale("es-MX", "es-MX", ["es-ES"])          // "es-ES": the browser knows better than the default
 */
import { locale as appLocale } from "@/i18n";

/** The BCP 47 tag to format times with: the first browser language in the app's language and with a region, else the app's own. */
export function viewerLocale(appTag: string, browser: readonly string[] = []): string {
  const base = appTag.split("-")[0].toLowerCase();
  const mine = browser.find((l) => l && l.split("-")[0].toLowerCase() === base && /^[a-z]{2,3}-[A-Za-z0-9]{2,}/.test(l));
  return mine ?? appTag;
}

const browserLangs = (): readonly string[] => (typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]);

/** "2:14 pm" or "14:14" in `zone`, by the viewer's locale. */
export function clockTime(at: number, zone: string, tag: string = viewerLocale(appLocale(), browserLangs())): string {
  return new Intl.DateTimeFormat(tag, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
}

/** Always 24-hour (14:30), for the places that must be exact. */
export const clockTime24 = (at: number, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).format(at);

/**
 * A clock time as someone typed it, as the plan keeps it ("HH:MM", 24-hour), for a text box that must also take
 * "~18:00" or "evening": "1830", "930", "18.30", "18h30", "6:30pm", "6 pm" and "18" all become a time. Anything
 * else (a word, an estimate) comes back as typed, trimmed.
 *
 *   typedTime("1830")    // "18:30"
 *   typedTime("6.30pm")  // "18:30"
 *   typedTime("~18:00")  // "~18:00"
 */
export function typedTime(raw: string): string {
  const s = raw.trim();
  // The half of the day only whole: "pm", "p.m.", with at most one space before it ("6p" and "6m" are not times).
  const m = s.toLowerCase().match(/^(\d{1,2})(?:[:.h]?(\d{2}))? ?(?:([ap])\.?m\.?)?$/);
  if (!m) return s;
  // "930" reads as 9:30, and a lone "1830" as 18:30: without a separator, the last two digits are the minutes.
  let hour = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3];
  if (min > 59) return s;
  if (half) {
    if (hour < 1 || hour > 12) return s;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  } else if (hour > 23) return s;
  return `${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
