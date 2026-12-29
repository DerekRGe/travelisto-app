/**
 * Which time zone a day's own times are in, and whether the day needs to say so (issue 77). Every time on a day page is
 * the clock where the day is spent. A reader on the other side of the world, or a plan that crosses zones, needs to be told
 * which clock that is; a reader in the trip's own zone on a one-zone plan does not.
 *
 *   dayZoneNote({ date: "2027-02-09", zone: "Europe/Lisbon", device: "America/Chicago", planZones: ["Europe/Lisbon"] })
 *   // { zone: "Europe/Lisbon", place: "Lisbon", short: "WET", long: "Western European Standard Time", offset: "UTC+0" }
 *   dayZoneNote({ date: "2027-02-09", zone: "Europe/Lisbon", device: "Europe/Lisbon", planZones: ["Europe/Lisbon"] })  // undefined
 *
 * Pure: the reader's zone is passed in (deviceZone() in zone-names.ts), so a test does not depend on the machine.
 */
import { zoneLong, zoneOffset, zonePlace, zoneShort } from "./zone-names";

export interface DayZoneInput {
  /** The day (ISO). */
  date: string;
  /** The zone the day's times are in: the zone settings give its city, else the trip's. */
  zone: string;
  /** The reader's own zone, when the browser says. */
  device?: string;
  /** Every zone the plan uses: the trip's, each `cityZones` entry, and the ends of its journeys. */
  planZones: readonly (string | undefined)[];
}

export interface DayZoneNote {
  zone: string;
  place: string;
  short: string;
  long: string;
  offset: string;
}

export function dayZoneNote({ date, zone, device, planZones }: DayZoneInput): DayZoneNote | undefined {
  // Noon UTC on the day: far enough from midnight in any zone that the day's offset is the one in force for most of it.
  const at = Date.parse(`${date}T12:00:00Z`);
  if (Number.isNaN(at)) return undefined;
  const offset = zoneOffset(zone, at);
  const elsewhere = !!device && zoneOffset(device, at) !== offset;
  const several = new Set([zone, ...planZones.filter((z): z is string => !!z)]).size > 1;
  if (!elsewhere && !several) return undefined;
  return { zone, place: zonePlace(zone), short: zoneShort(zone, at), long: zoneLong(zone, at), offset };
}
