/** A plan time with its place, and the viewer's own time underneath when it differs. */
import { locale, t } from "@/i18n";
import { cityName, useCities } from "@/lib/items";
import { clockTime, type TimeWord, viewerZone, zonedDate, zoneOffset } from "@/lib/family-time";
import { tripSettings } from "@/shared/trip-settings";

/** A departure city outside the route has no city row, only its slug. */
export function usePlaceName() {
  const cities = useCities();
  return (slug?: string) => {
    const name = cityName(cities, slug).en;
    return name === slug ? name.replace(/(^|-)(\w)/g, (_, sep: string, c: string) => (sep ? " " : "") + c.toUpperCase()) : name;
  };
}

export const dayAndTime = (at: number, zone: string) => `${zonedDate(at, zone, locale(), { weekday: "short" })} ${clockTime(at, zone)}`;

/** "Thu 19:00 for you", or nothing when the viewer is on that zone's time. */
export function forYou(at: number, zone: string): string | null {
  const mine = viewerZone();
  return zoneOffset(at, mine) === zoneOffset(at, zone) ? null : t.family.forYou(dayAndTime(at, mine));
}

export function When({ at, zone, place, word }: { at: number; zone: string; place?: string; word?: TimeWord }) {
  const placeName = usePlaceName();
  const where = zone === tripSettings().timeZone ? t.family.inCountry : t.family.inPlace(placeName(place));
  const you = word ? null : forYou(at, zone);
  return (
    <span className="text-sm text-ink-2">
      {word ? `${zonedDate(at, zone, locale(), { weekday: "short" })} ${t.family.timeWords[word]}` : dayAndTime(at, zone)} {where}
      {you && <span className="text-ink-3"> · {you}</span>}
    </span>
  );
}

/**
 * The time column of a day's thread, the one place a stop says when (O-F29): the plan's time, the place when it isn't the
 * trip's country, and under it the viewer's own time when theirs differs ("Fri 8:00 AM for you").
 */
export function StopTime({ at, zone, word, place, muted, until }: { at: number; zone: string; word?: TimeWord; place?: string; muted?: boolean; until?: number }) {
  const placeName = usePlaceName();
  const you = word ? null : forYou(at, zone);
  return (
    <div className="w-[5.25rem] shrink-0 sm:w-28">
      <div className={`font-semibold whitespace-nowrap tabular-nums ${muted ? "text-ink-2" : "text-ink"}`}>{word ? t.family.timeWords[word] : clockTime(at, zone)}</div>
      {until !== undefined && !word && <div className="text-xs whitespace-nowrap tabular-nums text-ink-3">–{clockTime(until, zone)}</div>}
      {place && <div className="text-xs leading-tight text-ink-3">{t.family.inPlace(placeName(place))}</div>}
      {you && <div className="mt-1 text-xs leading-tight text-ink-3 tabular-nums">{you}</div>}
    </div>
  );
}
