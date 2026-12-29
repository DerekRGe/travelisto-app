/** Tonight's hotel and the day's weather, the two things family ask about. */
import { DayWeather } from "@/components/itinerary/Weather";
import { usePlaceName } from "@/components/family/When";
import { tripSettings } from "@/shared/trip-settings";
import { locale, t } from "@/i18n";
import { nightOf } from "@/lib/nights";
import { useNightSplit } from "@/lib/night-split";
import type { ContentBundle, Day } from "@/shared/schema";

/**
 * A night only some spend flying (one traveler flying in while the others are already there; lib/night-split.ts) gets a line
 * per group, so "on the plane" is never said of people who are not: the others at the day's hotel, else in their place.
 */
export function Tonight({ data, day }: { data: ContentBundle; day: Day }) {
  const { inFlight, hotel } = nightOf(data, day.date);
  const split = useNightSplit(data, day.date);
  const placeName = usePlaceName();
  const f = t.family.now;
  const list = (who: string[]) => new Intl.ListFormat(locale(), { style: "long", type: "conjunction" }).format(who);
  if (!day.weather && !hotel && !inFlight && !split) return null;
  const staying = split?.staying.length ? (hotel ? f.tonightAt(list(split.staying), hotel.name_en) : split.place ? f.tonightIn(list(split.staying), placeName(split.place)) : undefined) : undefined;
  const address = hotel?.address_local && (
    <p lang={tripSettings().localScript?.lang} className="mt-1 font-zh select-all">
      {hotel.address_local}
    </p>
  );
  return (
    <section aria-label={f.facts} className="space-y-3 text-sm text-ink-2">
      {split ? (
        <div>
          <p className="font-display text-xl text-ink">{f.tonightTitle}</p>
          <ul className="mt-1.5 space-y-1 text-copy text-ink">
            <li>{f.tonightOnPlane(list(split.flying))}</li>
            {staying && <li>{staying}</li>}
          </ul>
          {staying && hotel && address}
        </div>
      ) : inFlight ? (
        <p className="font-display text-xl text-ink">{f.tonightFlying}</p>
      ) : (
        hotel && (
          <div>
            <p className="font-display text-xl text-ink">{f.tonight(hotel.name_en)}</p>
            {address}
          </div>
        )
      )}
      <DayWeather date={day.date} fallback={day.weather} />
    </section>
  );
}
