-- 2027-01-01: the second copy of every file, in a bucket of its own (worker/file-copies.ts). Shared database; only adds tables.
--   file_copy_runs  one row per trip, and ':shared' for what belongs to no trip: the day its files were last checked in full, when a
--                   check last failed, what is held, and whether old copies are being kept because too many files went at once
--                   (released_at: an operator said those gone by then were meant to go).
--   file_copy_gone  a copy whose file is no longer there (deleted, or replaced by another version), and when that was first seen: the
--                   copy is removed 30 days later. File names are in the keys, so neither table is ever logged.
CREATE TABLE IF NOT EXISTS file_copy_runs (
  owner TEXT PRIMARY KEY,
  checked_on TEXT,
  failed_at TEXT,
  files INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  released_at TEXT
);
CREATE TABLE IF NOT EXISTS file_copy_gone (
  copy_key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  gone_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS file_copy_gone_owner ON file_copy_gone (owner, gone_at);
