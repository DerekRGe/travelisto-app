-- 2026-12-08 (issue 73): a traveler's unavailable hours. A friend or relative who lives where the group is visiting may have to
-- work, or have a concert, on some days: they put those hours into the trip so the others can plan round them. It is live state of
-- the person, never part of the plan: no proposal, no publish, nothing for followers (src/shared/availability.ts, worker/availability.ts).
--
--   availability   one row per block. `user_id` is an account id (never a name), taken from the session when the block is made.
--                  `date` is an ISO trip date, `start_time` and `end_time` are 24-hour "HH:MM" in the trip's own time zone, on the
--                  same day (start before end). `reason` is the free text the person typed ("work", "concert"): personal, so it
--                  is never logged. Several blocks per person per day are allowed.
CREATE TABLE availability (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (start_time < end_time)
);
CREATE INDEX availability_date ON availability (date, start_time);
