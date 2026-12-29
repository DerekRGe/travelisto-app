-- 2026-12-05 (roadmap U.5c): a trip's life after it ends. Shared database; only adds columns (with defaults) and a table.
-- `life`: 'active'; 'archived' (read-only: reads work, every write is refused, the timer skips it); 'deleting' (its export is
-- complete and its data is being removed: it is no longer served). A trip deleted to the end has no row here at all.
-- `archive_after_days`: days after the trip's last date it becomes archived; NULL is the platform default (90, worker/trip-life.ts).
-- `archived_at`, `restored_at`: when it was last archived and restored (the clock counts from a restore).
ALTER TABLE trips ADD COLUMN life TEXT NOT NULL DEFAULT 'active' CHECK (life IN ('active', 'archived', 'deleting'));
ALTER TABLE trips ADD COLUMN archive_after_days INTEGER;
ALTER TABLE trips ADD COLUMN archived_at TEXT;
ALTER TABLE trips ADD COLUMN restored_at TEXT;
-- One row per trip being deleted or deleted: the stage it has reached, the list cursor while files are copied, what the export holds,
-- and when the export goes (EXPORT_KEEP_DAYS after the delete). `last_error` is a code, never a message from a remote service.
-- `name` and `hostname` are the trip's, kept so the admin page can still say which trip it was once its index row is gone.
CREATE TABLE IF NOT EXISTS trip_deletions (
  trip_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  hostname TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('export_db', 'export_files', 'export_manifest', 'remove_files', 'remove_db', 'remove_index', 'done', 'purged')),
  requested_by TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cursor TEXT,
  files INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  db_rows INTEGER,
  db_bytes INTEGER,
  exported_at TEXT,
  deleted_at TEXT,
  export_expires_at TEXT,
  purged_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  lease_until TEXT
);
