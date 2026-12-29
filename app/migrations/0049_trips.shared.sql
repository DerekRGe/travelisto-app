-- 2026-12-04: the trips index (roadmap 1.3). One row per trip: the hostname it answers on and its settings
-- (src/shared/trip-settings.ts, validated on read and on write by worker/trips.ts). The Worker resolves each
-- request's hostname to a row here, then runs the request with that trip's settings.
-- Stepping stone: the trip's own DATA still lives in this database's other tables until roadmap 1.6 moves it to a
-- database per trip. The index stays here. Nothing else belongs in this table.
CREATE TABLE trips (
  id         TEXT PRIMARY KEY,
  hostname   TEXT NOT NULL UNIQUE,
  settings   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
