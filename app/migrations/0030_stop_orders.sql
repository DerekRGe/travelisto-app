-- 2026-11-25: a day's stops dragged into a new order on the Day page by any traveler (worker/stops.ts,
-- src/shared/stop-order.ts). Reversible, so no vote. One row per day for the whole group; deleting it puts the
-- day back in the day file's order. Triage writes the order into the day file (with new times and directions)
-- and sets applied_at; a deploy built after that ignores the row.
CREATE TABLE stop_orders (
  date TEXT PRIMARY KEY,               -- "2026-11-25"
  stop_keys TEXT NOT NULL,             -- JSON array of stop keys in the new order (src/shared/stops.ts)
  set_by TEXT NOT NULL,                -- the traveler who last moved a stop
  set_at TEXT NOT NULL,
  applied_at TEXT                      -- when triage wrote it into the day file
);
