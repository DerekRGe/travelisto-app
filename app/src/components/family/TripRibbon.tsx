/**
 * The trip's days as one strip, grouped by where we sleep (src/shared/nights.ts, the same runs as Days): done, today,
 * still to come. Every group is named; today's name is always whole, and its neighbours shorten to make room. Each day opens.
 */
import clsx from "clsx";
import { Link } from "react-router";
import { t } from "@/i18n";
import { fmtDay } from "@/lib/dates";
import { tripChapters } from "@/lib/family-chapters";
import type { ContentBundle } from "@/shared/schema";
import { usePlaceName } from "./When";

export function TripRibbon({ data, today }: { data: ContentBundle; today: string }) {
  const placeName = usePlaceName();
  return (
    <nav aria-label={t.family.ribbon.label} className="flex gap-1.5">
      {tripChapters(data).map((g) => {
        const here = g.days.some((d) => d.date === today);
        return (
          <div key={g.city + g.days[0].date} className={clsx(here ? "shrink-0" : "min-w-0")} style={{ flex: here ? `${g.days.length} 0 auto` : `${g.days.length} 1 0%` }}>
            <div className="flex gap-px">
              {g.days.map((d) => (
                <Link key={d.date} to={`/itinerary/${d.date}`} aria-label={fmtDay(d.date)} aria-current={d.date === today ? "date" : undefined} className="press flex h-11 min-w-3 flex-1 items-center">
                  <span className={clsx("block w-full rounded-full", d.date === today ? "h-3.5 bg-accent" : d.date < today ? "h-1.5 bg-accent/60" : "h-1.5 bg-line-strong")} />
                </Link>
              ))}
            </div>
            <div className={clsx("text-xs whitespace-nowrap", here ? "font-semibold text-ink" : "truncate text-ink-3")}>{g.city === "transit" ? t.itinerary.inTransit : placeName(g.city)}</div>
          </div>
        );
      })}
    </nav>
  );
}
