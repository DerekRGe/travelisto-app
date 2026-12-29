-- 2026-12-01 (C1): any traveler can add, drop, move, retime or note a stop on today or tomorrow (trip time, TRIP_TZ) at once,
-- with their name on it and Undo, and no vote (worker/stop-edits.ts, src/shared/stop-edits.ts). One row per edit; Undo
-- sets reverted_at. Every reader lays the live edits over the day file (planDay), family included (worker/assets.ts).
-- Once the day is over triage writes them into the day file and sets applied_at; a deploy built after that ignores them.
CREATE TABLE stop_edits (
  id TEXT PRIMARY KEY,                 -- made on the phone ("se-…"): a retry is the same edit; an added stop's key is date~id
  date TEXT NOT NULL,                  -- the day the stop is on when the edit is made (today or tomorrow then)
  action TEXT NOT NULL CHECK (action IN ('add','drop','move','retime','note')),
  stop_key TEXT,                       -- the stop it changes (drop, move, retime, note)
  item_id TEXT,                        -- add: a catalogue item
  title TEXT,                          -- add: the item's name, or a typed-in one
  title_local TEXT,
  kind TEXT,                           -- add: meal, sight, activity, shopping, free
  stop_group TEXT,                     -- add: whose part of a split day
  time TEXT,                           -- add / retime: HH:MM
  note TEXT,                           -- add / note: travelers only
  to_date TEXT,                        -- move: the other of today and tomorrow
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  reverted_at TEXT,
  reverted_by TEXT,
  applied_at TEXT                      -- when triage wrote it into the day file
);
CREATE INDEX stop_edits_date ON stop_edits (date);
