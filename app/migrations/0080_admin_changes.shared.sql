-- 2026-12-05 (roadmap U.5a): what a platform admin changed, and who. Shared database; only adds a table.
-- One row per change an admin made to a trip or an account from the admin pages: the admin's account id (or 'admin-token' for the
-- operator's command line), what kind of change, which trip and which account it was about, and the NAMES of the settings it
-- changed (keys such as "name" or "dates", never their values). Nothing a person typed is stored here.
CREATE TABLE IF NOT EXISTS admin_changes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  trip_id TEXT,
  target_id TEXT,
  fields TEXT
);
CREATE INDEX IF NOT EXISTS admin_changes_trip ON admin_changes (trip_id, at);
