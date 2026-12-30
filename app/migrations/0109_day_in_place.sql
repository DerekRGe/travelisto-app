-- 2026-12-31: a day is changed on the day itself (roadmap E.4; docs/development/architecture.md section 6). `stop_edits` also holds the day's own
-- words (`day_title` in `title`, `day_summary` in the new `summary`) and, for any stop, who it is for (`people`, in `stop_group`), the way there
-- (`travel`, in the new `travel`) and its notes (`notes`, in `note`, replacing what was there).
-- SQLite can't change a CHECK, so the table is rebuilt with the new actions allowed; every row and column is kept.
-- Columns as they stand after migrations 0105 and 0108 (restored_at).
CREATE TABLE stop_edits_new (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add','drop','move','retime','note','block','optional','rename','day_title','day_summary','people','travel','notes')),
  stop_key TEXT,
  item_id TEXT,
  title TEXT,
  title_local TEXT,
  kind TEXT,
  stop_group TEXT,
  time TEXT,
  note TEXT,
  to_date TEXT,
  set_by_id TEXT NOT NULL,
  set_at TEXT NOT NULL,
  reverted_at TEXT,
  reverted_by_id TEXT,
  applied_at TEXT,
  reviewed_at TEXT,
  review_changeset TEXT,
  end_time TEXT,
  refs TEXT,
  member TEXT CHECK (member IS NULL OR member IN ('in','out')),
  optional INTEGER CHECK (optional IS NULL OR optional IN (0,1)),
  address TEXT,
  restored_at TEXT,
  summary TEXT,
  travel TEXT
);
INSERT INTO stop_edits_new (id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by_id,set_at,reverted_at,reverted_by_id,applied_at,reviewed_at,review_changeset,end_time,refs,member,optional,address,restored_at)
  SELECT id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by_id,set_at,reverted_at,reverted_by_id,applied_at,reviewed_at,review_changeset,end_time,refs,member,optional,address,restored_at FROM stop_edits;
DROP TABLE stop_edits;
ALTER TABLE stop_edits_new RENAME TO stop_edits;
CREATE INDEX stop_edits_date ON stop_edits (date);
