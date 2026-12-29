/**
 * The time zone the Days calendar draws flights in (issue 98): the phone's or computer's own unless the person picks another,
 * and that pick is kept on this device (like the display currency), so it holds while they stay in the app. Nothing is sent
 * anywhere. Choosing the device's own zone again forgets the pick, so a traveler's device that changes zone is followed.
 *
 *   readCalendarZone()                  // "Asia/Tokyo", or null for "the device's own"
 *   writeCalendarZone(null)             // back to the device's zone
 *   zoneChoices(device, tripZones)      // { device, trip: [...], rest: [...] } for the selector
 */
import { isValidTimeZone } from "@/shared/deadline";
import { tripSettings } from "@/shared/trip-settings";

export const CALENDAR_ZONE_KEY = `${tripSettings().storagePrefix}:calendar-zone`;

/** The saved pick, when there is one the browser still knows. */
export function readCalendarZone(): string | null {
  try {
    const v = localStorage.getItem(CALENDAR_ZONE_KEY);
    return v && isValidTimeZone(v) ? v : null;
  } catch {
    return null;
  }
}

/** Keeps the pick; null forgets it. */
export function writeCalendarZone(zone: string | null) {
  try {
    if (zone) localStorage.setItem(CALENDAR_ZONE_KEY, zone);
    else localStorage.removeItem(CALENDAR_ZONE_KEY);
  } catch {
    /* storage blocked: the pick lasts until the page is left */
  }
}

/** Every zone the browser names, or none where it cannot list them. */
export function allZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    return [];
  }
}

/** The selector's zones: the device's own, then the ones this trip uses (in the order given), then all the rest by name. Each zone once. */
export function zoneChoices(device: string, tripZones: readonly string[], every: readonly string[] = allZones()): { device: string; trip: string[]; rest: string[] } {
  const seen = new Set([device]);
  const trip = tripZones.filter((z) => !seen.has(z) && !!seen.add(z));
  const rest = every.filter((z) => !seen.has(z) && !!seen.add(z));
  return { device, trip, rest };
}
