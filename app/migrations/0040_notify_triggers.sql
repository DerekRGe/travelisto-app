-- 2026-12: what the notification triggers (worker/notify-triggers.ts, D1 and D2) must remember. Additive only.

-- Each person's time zone (an IANA name), sent by the browser when a device subscribes. Quiet hours (22:00-07:00)
-- are judged in it; travelers are on trip time (TRIP_TZ) during the trip whatever it says.
CREATE TABLE notify_zone (
  email TEXT PRIMARY KEY,
  tz TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Notifications held back during quiet hours. Each goes out at 07:00 local, collapsed per kind.
-- title/body are JSON ({"en": "...", "es-MX": "..."}), exactly what notify() was given.
CREATE TABLE notify_pending (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  kind TEXT NOT NULL,
  dedupe TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  travelers_only INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (email, dedupe)
);

-- Journal posts waiting to be announced: several within a few minutes become one notification.
CREATE TABLE notify_journal_pending (
  post_id TEXT PRIMARY KEY,
  author TEXT NOT NULL,
  trip_date TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  travelers_only INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Things done once (a task that became overdue for a person, ...): key = what, per person.
CREATE TABLE notify_marks (
  mark TEXT PRIMARY KEY,
  at TEXT NOT NULL
);

-- D2: has this person wrapped up (or put off) this day? One row per person per day.
CREATE TABLE wrap_up_days (
  email TEXT NOT NULL,
  date TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('done', 'dismissed')),
  at TEXT NOT NULL,
  PRIMARY KEY (email, date)
);
