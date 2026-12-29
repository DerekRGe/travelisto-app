-- F09 (2026-11-10): expense row versions and tombstones, so an old offline edit can't overwrite a newer
-- one or bring back a deleted spend. Additive only: every existing row starts at version 1.
ALTER TABLE expenses ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE expense_tombstones (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,    -- the row's version when it was deleted
  deleted_by TEXT NOT NULL,
  deleted_at TEXT NOT NULL
);
