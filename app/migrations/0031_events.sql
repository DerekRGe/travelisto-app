-- 2026-12-01: first-party usage events and a small audit trail (worker/events.ts, src/lib/track.ts).
-- usage_events holds no IP, no user agent, no free text and no item ids: `path` is a route PATTERN
-- ("/itinerary/:date"), `detail` a short slug (a tab name or the NAME of a query parameter, never its value).
-- `session` is random per app launch and is not kept across launches. Deleted after 400 days by the cron.
CREATE TABLE usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,                    -- UTC ISO, set by the worker
  user TEXT NOT NULL,                  -- from the session, never the request body
  role TEXT NOT NULL,                  -- traveler | family
  kind TEXT NOT NULL,                  -- view | action
  name TEXT NOT NULL,                  -- slug: "view", "vote.set", "journal.post"
  path TEXT,                           -- route pattern
  detail TEXT,                         -- tab / sheet name, a slug
  phase TEXT,                          -- before | during | after
  day INTEGER,                         -- trip day number while the trip runs
  session TEXT,                        -- random per launch
  device TEXT,                         -- phone | tablet | desktop
  lang TEXT,
  standalone INTEGER,                  -- installed PWA
  online INTEGER                       -- was the device online when it happened
);
CREATE INDEX usage_events_at ON usage_events (at);
CREATE INDEX usage_events_name ON usage_events (name);

-- Who added a photo / whose request wrote a receipt (NULL for rows from before this migration).
ALTER TABLE journal_photos ADD COLUMN added_by TEXT;
ALTER TABLE expense_receipts ADD COLUMN added_by TEXT;

-- What a vote change or removal, a deleted comment and a deleted expense looked like before.
CREATE TABLE change_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user TEXT NOT NULL,
  entity TEXT NOT NULL,                -- vote | comment | expense
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,                -- delete | change
  before TEXT                          -- JSON of the row, capped at 2000 characters
);
CREATE INDEX change_events_at ON change_events (at);
