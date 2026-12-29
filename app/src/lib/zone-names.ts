/**
 * Words for a time zone, for a reader who is somewhere else: what the zone is called at a given moment, how far it is
 * from UTC then, and the place its IANA name is after.
 *
 *   zoneShort("America/Los_Angeles", at)    // "PST" (or "GMT-8" where the reader's language has no short name for it)
 *   zoneLong("America/Los_Angeles", at)     // "Pacific Standard Time"
 *   zoneOffset("Asia/Kolkata", at)        // "UTC+5:30"
 *   zonePlace("America/Los_Angeles")  // "Los Angeles"
 *
 * The moment matters: the same zone is "PST" in January and "PDT" in July. Each returns "" (or the zone's own id) rather
 * than throw when the browser does not know the zone.
 */
import { locale as appLocale } from "@/i18n";
import { viewerLocale } from "@/lib/time-format";

const browserLangs = (): readonly string[] => (typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]);
const tagNow = () => viewerLocale(appLocale(), browserLangs());

function namePart(zone: string, at: number, style: "short" | "long" | "shortOffset", tag: string): string {
  try {
    return new Intl.DateTimeFormat(tag, { timeZone: zone, timeZoneName: style }).formatToParts(new Date(at)).find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

/** The zone's short name at that moment in the reader's language ("PST", "AEDT"), or its offset ("GMT-8") where there is none. */
export const zoneShort = (zone: string, at: number, tag: string = tagNow()): string => namePart(zone, at, "short", tag) || zone;

/** The zone's full name at that moment ("Pacific Standard Time"). */
export const zoneLong = (zone: string, at: number, tag: string = tagNow()): string => namePart(zone, at, "long", tag) || zone;

/** Hours from UTC at that moment: "UTC-8", "UTC+5:30", "UTC" itself for none. */
export function zoneOffset(zone: string, at: number): string {
  const m = namePart(zone, at, "shortOffset", "en-US").match(/^GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/);
  if (!m) return "";
  const minutes = m[3] && m[3] !== "00" ? `:${m[3]}` : "";
  return m[1] && (Number(m[2]) || minutes) ? `UTC${m[1]}${Number(m[2])}${minutes}` : "UTC";
}

/** The place an IANA zone is named after: "America/Los_Angeles" -> "Los Angeles". */
export const zonePlace = (zone: string): string => zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ");

/** The zone this phone or computer is set to, or undefined when the browser will not say. */
export function deviceZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
