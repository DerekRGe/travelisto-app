-- 2026-12-03: a stop can be marked optional (a detour, as `optional: true` in a day file) or made part of the day
-- again in the app (src/shared/stop-edits.ts action `optional`; the latest per stop wins). With the group rule
-- "Who can change a day's stops directly" set to "any" (D1 meta `group_rules`, worker/group-rules.ts; no table needed)
-- any trip day can be edited before the trip too.
-- SQLite can't change a CHECK, so the table is rebuilt with the new action allowed; every row and column is kept.
CREATE TABLE stop_edits_new (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add','drop','move','retime','note','block','optional')),
  stop_key TEXT,
  item_id TEXT,
  title TEXT,
  title_local TEXT,
  kind TEXT,
  stop_group TEXT,
  time TEXT,
  note TEXT,
  to_date TEXT,
  set_by TEXT NOT NULL,
  set_at TEXT NOT NULL,
  reverted_at TEXT,
  reverted_by TEXT,
  applied_at TEXT,
  reviewed_at TEXT,
  review_changeset TEXT,
  end_time TEXT,
  refs TEXT,
  member TEXT CHECK (member IS NULL OR member IN ('in','out')),
  optional INTEGER CHECK (optional IS NULL OR optional IN (0,1))  -- optional: 1 marks the stop optional, 0 makes it part of the day
);
INSERT INTO stop_edits_new (id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by,set_at,reverted_at,reverted_by,applied_at,reviewed_at,review_changeset,end_time,refs,member)
  SELECT id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by,set_at,reverted_at,reverted_by,applied_at,reviewed_at,review_changeset,end_time,refs,member FROM stop_edits;
DROP TABLE stop_edits;
ALTER TABLE stop_edits_new RENAME TO stop_edits;
CREATE INDEX stop_edits_date ON stop_edits (date);
