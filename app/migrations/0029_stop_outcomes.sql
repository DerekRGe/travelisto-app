-- 2026-11-25: optional stops ("detours") on the Day page, marked Went or Skipped by any traveler
-- (worker/stops.ts, src/shared/stops.ts). Reversible, so no vote. Family see an optional stop only once
-- it's 'done' (worker/assets.ts). One row per stop for the whole group; deleting it means "not decided".
CREATE TABLE stop_outcomes (
  stop_key TEXT PRIMARY KEY,           -- "2026-11-25~sh-the-roof" (date ~ ref, or ~n<position> without one)
  outcome TEXT NOT NULL CHECK (outcome IN ('done','skipped')),
  set_by TEXT NOT NULL,                -- the traveler who marked it
  set_at TEXT NOT NULL
);
