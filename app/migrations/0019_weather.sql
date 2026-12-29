-- 2026-11-02: live weather forecasts for each trip city and day (Open-Meteo, refreshed by the cron every 6 h).
-- One row per city slug and date; a refresh replaces the row. When the last fetch happened lives in meta
-- (weather_fetched_at, weather_attempted_at). Additive only.
CREATE TABLE weather_forecasts (
  city TEXT NOT NULL,           -- city slug, as in the day files (harbourtown, baytown, mount-test, â¦)
  date TEXT NOT NULL,           -- local date on the trip clock (TRIP_TZ), YYYY-MM-DD
  code INTEGER,                 -- WMO weather code
  t_max REAL,                   -- degrees C
  t_min REAL,
  feels_max REAL,               -- apparent temperature, degrees C
  feels_min REAL,
  rain_chance INTEGER,          -- max precipitation probability, percent
  rain_mm REAL,                 -- precipitation sum, mm
  wind_max REAL,                -- km/h
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (city, date)
);
