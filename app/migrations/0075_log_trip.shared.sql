-- 2026-12-04 (roadmap H.12, audit A2): logs know their trip. Shared database; only adds.
-- `log_lines.trip_id`: the trip a durable line is about (`trips.id`), NULL for a platform line (the portal host, the tick's own steps)
-- and for every line written before this migration.
-- `log_rollup_trip`: the daily counts, now keyed by trip too ('' = the platform's own). The old `log_rollup` cannot take another key column
-- (its primary key is fixed), so it stays as read-only history: an older Worker still writing to it during a deploy is harmless, and the
-- reads show its rows as trip "unattributed" until the 400-day retention removes them.
ALTER TABLE log_lines ADD COLUMN trip_id TEXT;
CREATE INDEX IF NOT EXISTS log_lines_trip ON log_lines (trip_id, ts);

CREATE TABLE IF NOT EXISTS log_rollup_trip (
  trip_id TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL,
  service TEXT NOT NULL,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '',
  step TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  status_class TEXT NOT NULL DEFAULT '',
  n INTEGER NOT NULL DEFAULT 0,
  dur_n INTEGER NOT NULL DEFAULT 0,
  dur_sum INTEGER NOT NULL DEFAULT 0,
  dur_max INTEGER NOT NULL DEFAULT 0,
  b0 INTEGER NOT NULL DEFAULT 0,
  b1 INTEGER NOT NULL DEFAULT 0,
  b2 INTEGER NOT NULL DEFAULT 0,
  b3 INTEGER NOT NULL DEFAULT 0,
  b4 INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (trip_id, day, service, event, outcome, route, step, role, status_class)
);
