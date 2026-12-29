-- 2026-12-05 (roadmap U.5d): requests to this trip's address, one row a day, for the admin's usage dashboard. A trip database's own
-- table (the shared database gets an empty copy, as with every trip file). Written in batches from each Worker isolate's count
-- (worker/request-count.ts), never one write per request. No person, no route: a day and a number.
CREATE TABLE IF NOT EXISTS request_days (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0
);
