-- Price quotes: a real price someone saw for a hotel, ticket, tour or restaurant
-- (as opposed to the repo's estimates). Timestamped server-side; the latest quote
-- per item is what the app shows while voting. /triage-backlog copies unsynced
-- quotes into budget/budget.csv (quoted_local, quoted_on) and acks them.

CREATE TABLE price_quotes (
  id TEXT PRIMARY KEY,                 -- pq-xxxxxx
  target_id TEXT NOT NULL,             -- item id (hotel, experience, restaurant, transport leg)
  user TEXT NOT NULL,                  -- who entered it (Alex | Blair | Casey)
  amount REAL NOT NULL,                -- > 0
  currency TEXT NOT NULL,              -- CNY | AUD | USD | CAD
  basis TEXT NOT NULL,                 -- total | per_night | per_person
  source TEXT,                         -- Trip.com, Klook, 12306, operator / hotel direct, ...
  url TEXT,
  note TEXT,
  created_at TEXT NOT NULL,            -- ISO timestamp (UTC) set by the worker
  synced_at TEXT                       -- set by /triage-backlog once copied into budget/budget.csv
);
CREATE INDEX price_quotes_target ON price_quotes(target_id);
