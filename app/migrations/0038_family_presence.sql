-- 2026-12-01: family presence. A traveler checks in with one tap ("We're here"), so family can tell
-- what happened from what was only planned (worker/presence.ts). The note is public to family: short, no coordinates.
CREATE TABLE checkins (
  id TEXT PRIMARY KEY,                 -- chosen by the phone (so Undo and a retry find the same row)
  at TEXT NOT NULL,                    -- ISO time of the check-in
  user TEXT NOT NULL,                  -- the traveler who tapped
  date TEXT NOT NULL,                  -- trip date (TRIP_TZ) of the day it's for
  stop_key TEXT,                       -- the stop ("2026-11-25~n2"), or null for a free check-in
  note TEXT,                           -- up to 140 characters, shown to family
  travelers TEXT NOT NULL              -- JSON array of first names this covers (a split day: just those people)
);
CREATE INDEX checkins_at ON checkins (at);

-- Things a person has seen once (the family welcome), kept per person rather than per device.
CREATE TABLE user_seen (
  email TEXT NOT NULL,
  what TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (email, what)
);
