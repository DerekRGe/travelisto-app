/**
 * "Where we sleep: Ribeira Riverside Apartments in Porto", in words, with Directions: one line on a day and under each place on
 * Days. The night comes from src/shared/nights.ts (lib/nights.ts), the one answer every page shares.
 */
import clsx from "clsx";
import { BedDouble, Navigation, Plane } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { DirectionsSheet, hasDirections, type DirectionsTarget } from "@/components/DirectionsSheet";
import { t } from "@/i18n";
import { cityName, itemHref, useCities } from "@/lib/items";
import { useContent } from "@/lib/content";
import { nightOf } from "@/lib/nights";

export function SleepLine({ date, className, directions = true, short = false }: { date: string; className?: string; directions?: boolean; /** "Sleep at Casa Rio" on one line, for a list of the day's facts. */ short?: boolean }) {
  const { data } = useContent();
  const cities = useCities();
  const [open, setOpen] = useState(false);
  const { hotel, inFlight, place, night } = nightOf(data, date);
  if (!hotel && !inFlight) return null;
  const s = t.itinerary.sleep;
  // The place, when we sleep somewhere other than where the day is spent.
  const elsewhere = place && place !== night?.dayPlace ? cityName(cities, place).en : undefined;
  const target: DirectionsTarget | undefined = hotel && { name_en: hotel.name_en, name_local: hotel.name_local, address_local: hotel.address_local, lat: hotel.lat, lng: hotel.lng };
  return (
    <div className={clsx("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2", short && "py-1.5", className)}>
      {/* At least 12rem wide: where there is less (large text), Directions moves under the words instead of squeezing them (D.18). */}
      <p className="flex min-w-0 flex-[1_1_12rem] items-baseline gap-1.5">
        {inFlight ? <Plane size={16} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden /> : <BedDouble size={16} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />}
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {!short && <span className="font-semibold text-ink">{s.label}: </span>}
          {inFlight ? (
            s.onPlane
          ) : short ? (
            <>
              <Link to={itemHref("hotel", hotel!.id)} className="hit font-medium text-ink underline decoration-line-strong underline-offset-2">
                {t.home.trip.sleepAt(hotel!.name_en)}
              </Link>
              {elsewhere && ` ${s.inPlace(elsewhere)}`}
            </>
          ) : (
            <>
              <Link to={itemHref("hotel", hotel!.id)} className="hit underline decoration-line-strong underline-offset-2 hover:text-ink">
                {hotel!.name_en}
              </Link>
              {elsewhere && ` ${s.inPlace(elsewhere)}`}
            </>
          )}
        </span>
      </p>
      {directions && target && hasDirections(target) && (
        <button type="button" onClick={() => setOpen(true)} className="btn btn-ghost btn-sm min-h-11 shrink-0" aria-label={t.itinerary.day.directionsTo(hotel!.name_en)}>
          <Navigation size={14} aria-hidden /> {t.itinerary.day.directions}
        </button>
      )}
      {target && open && <DirectionsSheet open={open} onClose={() => setOpen(false)} place={target} />}
    </div>
  );
}
