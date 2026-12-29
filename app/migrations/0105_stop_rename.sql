-- 2026-12-18: a traveler can rename a stop they added to a day (src/shared/stop-edits.ts action `rename`: `title`, and
-- optionally `title_local`, `kind` and `address`, on the stop key of a stop added in the app; the latest per stop wins).
-- SQLite can't change a CHECK, so the table is rebuilt with the new action allowed; every row and column is kept.
-- Columns as they stand after migrations 0033, 0044, 0045, 0047, 0057 (set_by_id, reverted_by_id) and 0102 (address).
CREATE TABLE stop_edits_new (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add','drop','move','retime','note','block','optional','rename')),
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
  address TEXT
);
INSERT INTO stop_edits_new (id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by_id,set_at,reverted_at,reverted_by_id,applied_at,reviewed_at,review_changeset,end_time,refs,member,optional,address)
  SELECT id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by_id,set_at,reverted_at,reverted_by_id,applied_at,reviewed_at,review_changeset,end_time,refs,member,optional,address FROM stop_edits;
DROP TABLE stop_edits;
ALTER TABLE stop_edits_new RENAME TO stop_edits;
CREATE INDEX stop_edits_date ON stop_edits (date);
