-- 2026-12-05 (roadmap U.5d): each trip's storage, counted once a day by the timer for the admin's usage dashboard. Shared database;
-- only adds a table. One row per trip: its database's size and the bytes and files under trips/<id>/ in the bucket (`partial`: the
-- count stopped at its page limit, so it is "at least"). Per trip only: nothing here is about a person.
CREATE TABLE IF NOT EXISTS trip_storage (
  trip_id TEXT PRIMARY KEY,
  db_bytes INTEGER,
  file_bytes INTEGER,
  file_count INTEGER,
  partial INTEGER NOT NULL DEFAULT 0,
  counted_on TEXT NOT NULL,
  counted_at TEXT NOT NULL
);
