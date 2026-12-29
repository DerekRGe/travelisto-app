-- 2026-12-02: blocks and planned lengths (src/shared/blocks.ts, src/shared/stop-edits.ts).
-- A stop can end at a set time (`end_time`, "HH:MM"): "14:00–16:00 at the market". A block is a stop with a start, an
-- end and an unordered list of places (`refs`, a JSON array of item ids): "13:00–18:00 · Shopping · Anfu Road area".
-- add: may carry end_time, and refs for a block. retime: may carry end_time ('' = no set end).
-- block (new): puts one place into a block or takes it out (item_id, member = 'in' | 'out'); the latest per place wins.
-- SQLite can't change a CHECK, so the table is rebuilt with the new action allowed; every row and column is kept.
CREATE TABLE stop_edits_new (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('add','drop','move','retime','note','block')),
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
  end_time TEXT,                       -- add / retime: "HH:MM"; retime '' clears it
  refs TEXT,                           -- add: a block's places, JSON array of item ids
  member TEXT CHECK (member IS NULL OR member IN ('in','out'))  -- block: put item_id in, or take it out
);
INSERT INTO stop_edits_new (id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by,set_at,reverted_at,reverted_by,applied_at,reviewed_at,review_changeset)
  SELECT id,date,action,stop_key,item_id,title,title_local,kind,stop_group,time,note,to_date,set_by,set_at,reverted_at,reverted_by,applied_at,reviewed_at,review_changeset FROM stop_edits;
DROP TABLE stop_edits;
ALTER TABLE stop_edits_new RENAME TO stop_edits;
CREATE INDEX stop_edits_date ON stop_edits (date);
