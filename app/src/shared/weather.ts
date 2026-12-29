/**
 * Live weather (GET /api/weather, worker/weather.ts): one forecast per trip city and day from Open-Meteo,
 * refreshed by the worker every 6 hours. The Day page shows it in place of the day file's typical range.
 */
import type { ClimateTable } from "./climate";

/** One city's forecast for one day (local date on the trip's clock). Temperatures °C, wind km/h. */
export interface WeatherDay {
  city: string;
  date: string;
  code: number | null;
  t_max: number | null;
  t_min: number | null;
  feels_max: number | null;
  feels_min: number | null;
  rain_chance: number | null;
  rain_mm: number | null;
  wind_max: number | null;
}

/**
 * GET /api/weather. `fetched_at` is the last successful refresh (null before the first one). `climate`: typical days the Worker worked
 * out for the plan's towns (worker/climate.ts), when the trip's settings carry none; read through `climateFor` (./climate.ts).
 */
export interface WeatherForecast {
  fetched_at: string | null;
  days: WeatherDay[];
  climate?: ClimateTable;
}

export type WeatherKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

/** The WMO weather code (Open-Meteo's `weather_code`) as one of a few kinds the app has an icon and label for. */
export function weatherKind(code: number | null | undefined): WeatherKind {
  if (code == null) return "cloudy";
  if (code <= 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "storm";
  return "cloudy";
}
