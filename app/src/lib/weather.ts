/**
 * Live weather for the itinerary (GET /api/weather; the worker refreshes it from Open-Meteo every 6 hours).
 *
 *   const forecast = useWeather();                       // WeatherForecast, or undefined until it loads
 *   weatherCities(data, "2026-11-12")                    // ["northgate", "westfield"]: where we are that day
 *   forecastFor(forecast, "westfield", "2026-11-13")          // WeatherDay | undefined
 *
 * Offline, the service worker answers with the last copy it saw (vite.config.ts); with none, the Day page
 * shows the day file's typical range instead.
 */
import { useEffect, useState } from "react";
import { nightOf } from "@/lib/nights";
import type { ContentBundle } from "@/shared/schema";
import type { WeatherDay, WeatherForecast } from "@/shared/weather";
import { destSlug } from "./items";

const RELOAD_MS = 30 * 60_000;
let cached: WeatherForecast | undefined;
let loadedAt = 0;
let inflight: Promise<WeatherForecast | undefined> | null = null;
const subs = new Set<(f: WeatherForecast) => void>();

function load(): Promise<WeatherForecast | undefined> {
  inflight ??= fetch("/api/weather", { headers: { accept: "application/json" } })
    .then((r) => (r.ok ? (r.json() as Promise<WeatherForecast>) : undefined))
    .then((f) => {
      if (f && Array.isArray(f.days)) {
        cached = f;
        loadedAt = Date.now();
        subs.forEach((s) => s(f));
      }
      return cached;
    })
    .catch(() => cached)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useWeather(): WeatherForecast | undefined {
  const [forecast, setForecast] = useState(cached);
  useEffect(() => {
    subs.add(setForecast);
    if (!cached || Date.now() - loadedAt > RELOAD_MS) void load();
    return () => {
      subs.delete(setForecast);
    };
  }, []);
  return forecast;
}

export const forecastFor = (f: WeatherForecast | undefined, city: string, date: string): WeatherDay | undefined =>
  f?.days.find((d) => d.city === city && d.date === date);

const prevDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

/**
 * The cities whose weather matters on a day, in the order we're in them: where we woke up, the day's city,
 * and where we sleep. A travel day has two (Northgate then Westfield). A day trip (Lakeside) drops its base city.
 */
export function weatherCities(data: ContentBundle | undefined, date: string): string[] {
  const day = data?.days.find((d) => d.date === date);
  const hotelCity = (on: string) => nightOf(data, on).place;
  const list = [hotelCity(prevDate(date)), day?.city, hotelCity(date)].filter((c): c is string => !!c && c !== "transit");
  const out = [...new Set(list)];
  const tripBases = new Set(
    (data?.destinations ?? []).filter((d) => d.day_trip_from && out.includes(destSlug(d))).map((d) => d.day_trip_from as string),
  );
  return out.filter((c) => !tripBases.has(c));
}
