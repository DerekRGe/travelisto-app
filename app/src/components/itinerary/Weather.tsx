/** The day's weather: the live forecast per city when there is one (src/lib/weather.ts), else that city's 10-year average (src/shared/climate.ts), in plain words. */
import clsx from "clsx";
import { ChevronDown, Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, type LucideIcon } from "lucide-react";
import { useContent } from "@/lib/content";
import { cityName, useCities } from "@/lib/items";
import { nightOf } from "@/lib/nights";
import { forecastFor, useWeather, weatherCities } from "@/lib/weather";
import { type Climate, climateFor } from "@/shared/climate";
import { weatherKind, type WeatherDay, type WeatherKind } from "@/shared/weather";
import { t } from "@/i18n";

const KIND_ICON: Record<WeatherKind, LucideIcon> = {
  clear: Sun,
  partly: CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  snow: CloudSnow,
  storm: CloudLightning,
};
/** Each kind's pill: a soft fill and a coloured icon (tokens in src/index.css). Text stays ink. */
const KIND_TINT: Record<WeatherKind, string> = {
  clear: "bg-wx-sun-soft [--wx-icon:var(--wx-sun)]",
  partly: "bg-wx-sun-soft [--wx-icon:var(--wx-sun)]",
  cloudy: "bg-wx-cloud-soft [--wx-icon:var(--wx-cloud)]",
  fog: "bg-wx-cloud-soft [--wx-icon:var(--wx-cloud)]",
  drizzle: "bg-wx-rain-soft [--wx-icon:var(--wx-rain)]",
  rain: "bg-wx-rain-soft [--wx-icon:var(--wx-rain)]",
  storm: "bg-wx-rain-soft [--wx-icon:var(--wx-rain)]",
  snow: "bg-wx-snow-soft [--wx-icon:var(--wx-snow)]",
};
/** Each kind's icon colour on the plain line (no pill). */
const KIND_ICON_TONE: Record<WeatherKind, string> = {
  clear: "text-wx-sun",
  partly: "text-wx-sun",
  cloudy: "text-wx-cloud",
  fog: "text-wx-cloud",
  drizzle: "text-wx-rain",
  rain: "text-wx-rain",
  storm: "text-wx-rain",
  snow: "text-wx-snow",
};
/** A typical (10-year average) day: a dashed outline instead of a fill, so it reads differently from a forecast without relying on colour. */
const TYPICAL_PILL = "border border-dashed border-line-strong [--wx-icon:var(--ink-3)]";
const PILL = "inline-flex items-center rounded-full tabular-nums text-ink";
/** Rain chances below this aren't worth a mention. */
const RAIN_SHOWN_FROM = 20;
const deg = (n: number | null) => (n == null ? "–" : `${Math.round(n)}°`);

/** "Sunny, High 9°, low 0°, feels like -3° to 7°, wind up to 15 km/h, 10% chance of rain": the full reading for a tooltip and screen readers. */
function describe(w: WeatherDay): string {
  const w2 = t.itinerary.weather;
  const parts = [w2.kinds[weatherKind(w.code)]];
  if (w.t_max != null && w.t_min != null) parts.push(w2.highLow(Math.round(w.t_max), Math.round(w.t_min)));
  if (w.feels_min != null && w.feels_max != null) parts.push(w2.feelsLike(Math.round(w.feels_min), Math.round(w.feels_max)));
  if (w.wind_max != null) parts.push(w2.wind(Math.round(w.wind_max)));
  if (w.rain_chance != null) parts.push(w2.rainChance(w.rain_chance));
  return parts.join(", ");
}

function useDayForecasts(date: string) {
  const { data } = useContent();
  const forecast = useWeather();
  const cities = weatherCities(data, date);
  const found = cities.flatMap((city) => {
    const w = forecastFor(forecast, city, date);
    return w ? [w] : [];
  });
  // Cities the forecast doesn't reach yet (more than 16 days out): their 10-year average instead.
  const typical = cities.flatMap((city) => {
    if (found.some((w) => w.city === city)) return [];
    const c = climateFor(city, date, forecast?.climate);
    return c ? [{ city, ...c }] : [];
  });
  return { cities, found, typical, fetchedAt: forecast?.fetched_at ?? null };
}

/** Whether `DayWeather` for this date and fallback draws anything (a heading above it should show only then). */
export function useHasDayWeather(date: string, fallback?: string): boolean {
  const { cities, found, typical } = useDayForecasts(date);
  return !!fallback || readingsFor(cities, found, typical).length > 0;
}

/** "Usually 10° / 0°; nights can drop to -4°, afternoons reach 15°; rain on 7% of days (2016–2025)" */
function describeTypical(c: Climate): string {
  return t.itinerary.weather.typicalDetail(c.hi, c.lo, c.cold, c.warm, c.rain);
}

/** High in bold, low quieter; a typical day says "Usually" first, in words (as Home does), never a "~". */
function HighLow({ hi, lo, typical }: { hi: number | null; lo: number | null; typical?: boolean }) {
  return (
    <>
      <span className="font-semibold">
        {typical && <span className="font-normal">{t.itinerary.weather.plain.usuallyShort} </span>}
        {deg(hi)}
      </span>
      <span className="text-ink-2"> / {deg(lo)}</span>
    </>
  );
}

/** One place's weather for a day, as words: a forecast where it reaches, else the usual weather for the date. */
interface Reading {
  city: string;
  /** The weather's icon; null for the usual weather (no forecast yet). */
  kind: WeatherKind | null;
  text: string;
  /** The full reading, for a tooltip. */
  title: string;
}

function readingsFor(cities: string[], found: WeatherDay[], typical: (Climate & { city: string })[]): Reading[] {
  const p = t.itinerary.weather.plain;
  return cities.flatMap((city): Reading[] => {
    const w = found.find((x) => x.city === city);
    if (w) {
      const kind = weatherKind(w.code);
      const temps = w.t_max != null && w.t_min != null ? p.dayNight(Math.round(w.t_max), Math.round(w.t_min)) : undefined;
      const rain = w.rain_chance != null && w.rain_chance >= RAIN_SHOWN_FROM ? p.rainChance(w.rain_chance) : undefined;
      return [{ city, kind, text: [t.itinerary.weather.kinds[kind], temps, rain].filter(Boolean).join(", "), title: describe(w) }];
    }
    const c = typical.find((x) => x.city === city);
    return c ? [{ city, kind: null, text: `${p.usually(c.hi, c.lo)}; ${p.rainOften(c.rain)}`, title: describeTypical(c) }] : [];
  });
}

/** One reading on one line: its icon, the place when there is more than one, and the words. */
function ReadingLine({ r, place }: { r: Reading; place?: string }) {
  const Icon = r.kind ? KIND_ICON[r.kind] : CloudSun;
  return (
    <span className="inline-flex min-w-0 items-start gap-1.5" title={r.title}>
      <Icon size={16} className={clsx("mt-0.5 shrink-0", r.kind ? KIND_ICON_TONE[r.kind] : "text-ink-3")} aria-hidden />
      <span className="min-w-0">
        {place && <span className="font-semibold text-ink">{place} · </span>}
        {r.text}
      </span>
    </span>
  );
}

/**
 * A day's weather in one line of plain words (roadmap D.10, S-F11), for where we sleep that night (else where the day is
 * spent): "Partly cloudy, 22° by day, 16° at night, 30% chance of rain", or before the forecast reaches the day "Usually
 * about 18° by day, 13° at night; rain about 1 day in 5". Other places that day are behind "Weather along the way". The day
 * file's own note shows only when there is nothing to compute from.
 */
export function DayWeather({ date, fallback }: { date: string; fallback?: string }) {
  const { data } = useContent();
  const allCities = useCities();
  const { cities, found, typical } = useDayForecasts(date);
  const read = readingsFor(cities, found, typical);
  if (read.length === 0) {
    if (!fallback) return null;
    return (
      <span className="inline-flex min-w-0 items-start gap-1.5">
        <CloudSun size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden />
        <span>{fallback}</span>
      </span>
    );
  }
  const sleep = nightOf(data, date).place;
  const spent = data?.days.find((d) => d.date === date)?.city;
  const lead = read.find((r) => r.city === sleep) ?? read.find((r) => r.city === spent) ?? read[0];
  const others = read.filter((r) => r !== lead);
  const name = (city: string) => cityName(allCities, city).en;
  return (
    <span className="inline-flex min-w-0 flex-col gap-0.5">
      <ReadingLine r={lead} place={others.length ? name(lead.city) : undefined} />
      {others.length > 0 && (
        <details className="group">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 text-ink-2 hover:text-ink [&::-webkit-details-marker]:hidden">
            <span className="underline decoration-line-strong underline-offset-2">{t.itinerary.weather.plain.along}</span>
            <ChevronDown size={14} className="shrink-0 transition-transform duration-(--motion-fast) group-open:rotate-180" aria-hidden />
          </summary>
          <span className="flex flex-col gap-1 pb-1">
            {others.map((r) => (
              <ReadingLine key={r.city} r={r} place={name(r.city)} />
            ))}
          </span>
        </details>
      )}
    </span>
  );
}

/** Day card: the day's own city (or the first we have) as a small pill, tinted for a forecast, and dashed and led by "Usually" for a typical day. */
export function WeatherChip({ date, city }: { date: string; city?: string }) {
  const { found, typical } = useDayForecasts(date);
  const w = found.find((x) => x.city === city) ?? found.at(-1);
  if (w) {
    const kind = weatherKind(w.code);
    const Icon = KIND_ICON[kind];
    return (
      <span className={`${PILL} gap-1 py-0.5 pr-2 pl-1.5 text-xs ${KIND_TINT[kind]}`} title={describe(w)}>
        <Icon size={14} className="shrink-0 text-(--wx-icon)" aria-hidden />
        <span className="sr-only">{describe(w)}</span>
        <span aria-hidden>
          <HighLow hi={w.t_max} lo={w.t_min} />
        </span>
      </span>
    );
  }
  const c = typical.find((x) => x.city === city) ?? typical.at(-1);
  if (!c) return null;
  return (
    <span className={`${PILL} gap-1 py-0.5 pr-2 pl-1.5 text-xs ${TYPICAL_PILL}`} title={`${t.itinerary.weather.typical}. ${describeTypical(c)}`}>
      <CloudSun size={14} className="shrink-0 text-(--wx-icon)" aria-hidden />
      <span className="sr-only">{`${t.itinerary.weather.typical}. ${describeTypical(c)}`}</span>
      <span aria-hidden>
        <HighLow hi={c.hi} lo={c.lo} typical />
      </span>
    </span>
  );
}

/**
 * The day's weather as one row of its facts (the `clear-pages` switch): the figures, and the sentence, with the other places on the
 * way, a tap away. The same readings as `DayWeather`.
 */
export function WeatherRow({ date, fallback }: { date: string; fallback?: string }) {
  const { data } = useContent();
  const allCities = useCities();
  const { cities, found, typical } = useDayForecasts(date);
  const read = readingsFor(cities, found, typical);
  const sleep = nightOf(data, date).place;
  const spent = data?.days.find((d) => d.date === date)?.city;
  const lead = read.find((r) => r.city === sleep) ?? read.find((r) => r.city === spent) ?? read[0];
  if (!lead)
    return fallback ? (
      <div className="flex min-h-11 items-center gap-1.5 py-1.5 text-sm text-ink-2">
        <CloudSun size={16} className="shrink-0 text-ink-3" aria-hidden />
        <span className="min-w-0">{fallback}</span>
      </div>
    ) : null;
  const w = found.find((x) => x.city === lead.city);
  const c = typical.find((x) => x.city === lead.city);
  const Icon = lead.kind ? KIND_ICON[lead.kind] : CloudSun;
  const rain = w?.rain_chance != null && w.rain_chance >= RAIN_SHOWN_FROM ? t.itinerary.weather.plain.rainChance(w.rain_chance) : undefined;
  return (
    <details className="group text-sm text-ink-2">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 hover:text-ink [&::-webkit-details-marker]:hidden">
        <Icon size={16} className={clsx("shrink-0", lead.kind ? KIND_ICON_TONE[lead.kind] : "text-ink-3")} aria-hidden />
        <span className="min-w-0 flex-1 tabular-nums text-ink">
          {lead.kind && `${t.itinerary.weather.kinds[lead.kind]} · `}
          <HighLow hi={w?.t_max ?? c?.hi ?? null} lo={w?.t_min ?? c?.lo ?? null} typical={!w} />
          {rain && <span className="text-ink-2"> · {rain}</span>}
        </span>
        <ChevronDown size={16} className="shrink-0 text-ink-3 transition-transform duration-(--motion-fast) group-open:rotate-180" aria-hidden />
      </summary>
      <div className="grid gap-1.5 pb-3">
        {[lead, ...read.filter((r) => r !== lead)].map((r) => (
          <ReadingLine key={r.city} r={r} place={read.length > 1 ? cityName(allCities, r.city).en : undefined} />
        ))}
      </div>
    </details>
  );
}
