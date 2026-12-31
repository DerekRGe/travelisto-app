/**
 * One quiet line under a day's heading saying which clock the day's times are on ("Times on this day are Lisbon time (WET,
 * UTC+0)"), when the reader's own zone is another or the plan crosses zones. Nothing otherwise. The decision is
 * lib/day-zone.ts; this only gathers the plan's zones.
 *
 *   <DayZoneLine date="2027-02-09" city="lisbon" />
 */
import { useMemo } from "react";
import { t } from "@/i18n";
import { useContent } from "@/lib/content";
import { dayZoneNote } from "@/lib/day-zone";
import { useJourneyTimes } from "@/lib/journey-zones";
import { deviceZone } from "@/lib/zone-names";
import { tripSettings } from "@/shared/trip-settings";

const DECIDED = new Set(["chosen", "booked", "confirmed"]);

export function DayZoneLine({ date, city, className, short = false }: { date: string; city?: string; className?: string; /** "Lisbon time", beside the heading over the times. */ short?: boolean }) {
  const { data } = useContent();
  const timesOf = useJourneyTimes();
  const settings = tripSettings();
  const planZones = useMemo(() => {
    const zones = new Set<string>([settings.timeZone, ...Object.values(settings.cityZones ?? {})]);
    for (const leg of data?.transport ?? []) {
      if (!DECIDED.has(leg.status)) continue;
      for (const f of timesOf(leg)?.flights ?? []) for (const z of [f.from.zone, f.to.zone]) if (z) zones.add(z);
    }
    return [...zones];
  }, [data, timesOf, settings]);
  const note = dayZoneNote({ date, zone: (city && settings.cityZones?.[city]) || settings.timeZone, device: deviceZone(), planZones });
  if (!note) return null;
  if (short)
    return (
      <span className={className} title={t.itinerary.day.zoneNote(note.place, note.short, note.offset)}>
        {t.itinerary.day.zoneShort(note.place)}
      </span>
    );
  return (
    <p className={className ?? "mt-1 text-meta text-ink-3"} title={t.transport.zoneTitle(note.long, note.offset)}>
      {t.itinerary.day.zoneNote(note.place, note.short, note.offset)}
    </p>
  );
}
